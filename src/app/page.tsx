"use client";
// トップページ。PDF/TXTのファイルか貼り付けたテキストを翻訳API(/api/translations)に1回で送り、結果を表示する。
// ログイン中に最後まで翻訳できたら、サーバーが履歴に保存する。リロード後も結果を復元する。

import { useEffect, useState } from "react";
import Link from "next/link";
import FileUploader from "@/components/FileUploader";
import SentenceList from "@/components/SentenceList";
import ShadowingSheet from "@/components/ShadowingSheet";
import RotatingText from "@/components/RotatingText";
import UsageNotice from "@/components/UsageNotice";
import { fetchUsage, useUsage } from "@/components/UsageProvider";
import { useSession } from "@/lib/auth-client";
import { overLimitMessage } from "@/lib/format";
import {
  requestTranslation,
  type RejectedBody,
  type TranslationDone,
  type TranslationRequest,
} from "@/lib/translation-client";
import type { Sentence, ProcessingState } from "@/types";

type InputMode = "file" | "text";
type ResultView = "cards" | "shadowing";
type SaveState = "idle" | "saved" | "error";
type PageState = ProcessingState & { historyLink?: boolean };

const SENTENCES_STORAGE_KEY = "pdfex:sentences";
const DISCONNECTED_SAVING_MESSAGE =
  "通信が切れたため、ここでは結果を表示できませんでした。翻訳はこのまま進みます。履歴を開くと「翻訳中」と表示され、最後まで翻訳できればそのまま履歴に残ります。履歴から消えていた場合は、もう一度お試しください。";
const DISCONNECTED_MESSAGE =
  "通信が切れたため、結果を受け取れませんでした。インターネットの接続を確認して、もう一度お試しください。";

// 引数: 翻訳の結果 / 返り値: 最後まで翻訳できなかったときの案内(できていれば null)
function problemMessage(result: TranslationDone): string | null {
  if (result.status === "complete") return null;
  const hasResult = result.sentences.length > 0;
  const parts: string[] = [];
  if (result.failedChunks > 0) parts.push(`${result.failedChunks}個のチャンクを翻訳できませんでした。`);
  if (result.status === "aborted") {
    parts.push(`続けて失敗したため、翻訳を中断しました(残り${result.notProcessed}個は処理していません)。`);
  }
  if (result.status === "incomplete") {
    parts.push(`時間がかかりすぎたため、途中で翻訳を止めました(残り${result.notProcessed}個は処理していません)。`);
  }
  if (hasResult) parts.push("翻訳できた分は表示していますが、一部が抜けているため履歴には保存されません。");
  parts.push(
    result.status === "incomplete"
      ? "文章を短く分けて、もう一度お試しください。"
      : "時間をおいて、もう一度お試しください。"
  );
  return parts.join("");
}

// 引数: 断られたときのステータスと本文 / 返り値: 画面に出す案内
async function rejectedMessage(status: number, body: RejectedBody): Promise<string> {
  if (status === 429 && (body.reason === "personal" || body.reason === "pool") && typeof body.required === "number") {
    const current = await fetchUsage();
    if (current) return overLimitMessage(body.required, current);
  }
  return body.error || "翻訳を始められませんでした。時間をおいて、もう一度お試しください。";
}

// 引数: なし / 返り値: トップページの画面(JSX)
export default function Home() {
  const { data: session } = useSession();
  const { refresh: refreshUsage } = useUsage();
  const [sentences, setSentences] = useState<Sentence[]>([]);
  const [state, setState] = useState<PageState>({ status: "idle" });
  const [inputMode, setInputMode] = useState<InputMode>("file");
  const [textInput, setTextInput] = useState("");
  const [resultView, setResultView] = useState<ResultView>("cards");
  const [saveState, setSaveState] = useState<SaveState>("idle");

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(SENTENCES_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<{
        version: number;
        sentences: Sentence[];
        resultView: ResultView;
      }>;
      if (parsed.version === 1 && Array.isArray(parsed.sentences)) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- 初回描画をサーバーと一致させるため、マウント後に保存済みの結果を復元する
        setSentences(parsed.sentences);
        if (parsed.resultView === "cards" || parsed.resultView === "shadowing") {
          setResultView(parsed.resultView);
        }
      }
    } catch {
    }
  }, []);

  useEffect(() => {
    try {
      if (sentences.length === 0) {
        sessionStorage.removeItem(SENTENCES_STORAGE_KEY);
      } else {
        sessionStorage.setItem(
          SENTENCES_STORAGE_KEY,
          JSON.stringify({ version: 1, sentences, resultView })
        );
      }
    } catch {
    }
  }, [sentences, resultView]);

  const isBusy = state.status === "extracting" || state.status === "processing";

  // 引数: 送る内容(題名と、本文かファイル) / 返り値: なし(サーバーで翻訳し、結果を画面に出す。保存はサーバーが行う)
  const translate = async (request: TranslationRequest) => {
    setSentences([]);
    setSaveState("idle");
    const loggedIn = Boolean(session?.user);

    const outcome = await requestTranslation(request, (completed, total) => {
      if (total <= 0) return;
      setState({
        status: "processing",
        progress: `Translating... ${Math.round((completed / total) * 100)}% (${completed}/${total} chunks)`,
        completedChunks: completed,
        totalChunks: total,
      });
    });
    void refreshUsage();

    if (outcome.kind === "done") {
      const { result } = outcome;
      setSentences(
        result.sentences.map((s, index) => ({
          id: `sentence-${index}`,
          original: s.original,
          translation: s.translation,
        }))
      );
      const problem = problemMessage(result);
      if (problem) {
        setState({ status: "error", error: problem });
        return;
      }
      setState({ status: "done" });
      setSaveState(result.documentId !== null ? "saved" : result.saveFailed ? "error" : "idle");
      return;
    }

    if (outcome.kind === "rejected") {
      setState({ status: "error", error: await rejectedMessage(outcome.status, outcome.body) });
      return;
    }

    if (outcome.kind === "error") {
      setState({ status: "error", error: outcome.error });
      return;
    }

    setState(
      outcome.started && loggedIn
        ? { status: "error", error: DISCONNECTED_SAVING_MESSAGE, historyLink: true }
        : { status: "error", error: DISCONNECTED_MESSAGE }
    );
  };

  // 引数: file(選択されたファイル) / 返り値: なし(ファイルをそのまま送って翻訳する)
  const handleFileSelected = async (file: File) => {
    setState({ status: "extracting", progress: "Uploading the file..." });
    try {
      const arrayBuffer = await file.arrayBuffer();
      const base64 = btoa(
        new Uint8Array(arrayBuffer).reduce((data, byte) => data + String.fromCharCode(byte), "")
      );
      await translate({ title: file.name, fileName: file.name, fileData: base64 });
    } catch (error) {
      setState({
        status: "error",
        error: error instanceof Error ? error.message : "An unexpected error occurred",
      });
    }
  };

  // 引数: なし / 返り値: なし(貼り付けたテキストを送って翻訳する)
  const handleTextSubmit = async () => {
    const trimmed = textInput.trim();
    if (!trimmed) return;
    setState({ status: "processing", progress: "Preparing translation..." });
    try {
      await translate({ title: trimmed.slice(0, 40), text: trimmed });
    } catch (error) {
      setState({
        status: "error",
        error: error instanceof Error ? error.message : "An unexpected error occurred",
      });
    }
  };

  return (
    <main className="min-h-screen py-12 px-4">
      <div className="max-w-3xl mx-auto space-y-8">
        <div className="text-center">
          <h1 className="text-3xl font-bold text-gray-900">
            <RotatingText
              texts={["Sentence Extractor", "例文自動生成機"]}
              interval={3000}
            />
          </h1>
          <p className="text-gray-500 mt-2">
            <RotatingText
              texts={[
                "Upload a PDF/TXT file or paste text to extract English sentences with Japanese translations and audio",
                "PDF/TXTファイルのアップロード、またはテキストの貼り付けから、英文の抽出・日本語翻訳・音声再生ができます",
              ]}
              interval={3000}
            />
          </p>
        </div>

        <UsageNotice />

        <div>
          <div className="flex justify-center gap-2 mb-4">
            <button
              type="button"
              onClick={() => setInputMode("file")}
              disabled={isBusy}
              className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors ${
                inputMode === "file"
                  ? "bg-blue-500 text-white"
                  : "bg-gray-100 text-gray-600 hover:bg-gray-200"
              } ${isBusy ? "opacity-50 cursor-not-allowed" : ""}`}
            >
              ファイルをアップロード
            </button>
            <button
              type="button"
              onClick={() => setInputMode("text")}
              disabled={isBusy}
              className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors ${
                inputMode === "text"
                  ? "bg-blue-500 text-white"
                  : "bg-gray-100 text-gray-600 hover:bg-gray-200"
              } ${isBusy ? "opacity-50 cursor-not-allowed" : ""}`}
            >
              テキストを貼り付け
            </button>
          </div>

          {inputMode === "file" ? (
            <FileUploader onFileSelected={handleFileSelected} disabled={isBusy} />
          ) : (
            <div className="space-y-3">
              <textarea
                value={textInput}
                onChange={(e) => setTextInput(e.target.value)}
                disabled={isBusy}
                placeholder="英文をここに貼り付けてください(YouTubeの文字起こしなど、長文もそのまま貼り付け可能です)"
                rows={10}
                className="w-full rounded-xl border-2 border-gray-300 p-4 text-sm text-gray-800 placeholder:text-gray-400 focus:border-blue-500 focus:outline-none disabled:opacity-50 disabled:cursor-not-allowed"
              />
              <button
                type="button"
                onClick={handleTextSubmit}
                disabled={isBusy || !textInput.trim()}
                className="w-full rounded-xl bg-blue-500 text-white font-medium py-3 transition-colors hover:bg-blue-600 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-blue-500"
              >
                このテキストを処理する
              </button>
            </div>
          )}
        </div>

        {isBusy && (
          <div className="text-center py-8">
            <svg className="animate-spin h-8 w-8 mx-auto text-blue-500 mb-3" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
            <p className="text-gray-600">{state.progress}</p>
          </div>
        )}

        {state.status === "error" && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-red-700">
            {state.error}
            {state.historyLink && (
              <Link href="/history" className="block mt-2 text-blue-600 hover:underline">
                履歴を見る
              </Link>
            )}
          </div>
        )}

        {state.status === "done" && sentences.length > 0 && (
          <p className="text-center text-sm text-gray-400">
            {!session?.user
              ? "ログインすると処理結果が履歴として保存されます"
              : saveState === "saved"
                ? "履歴に保存しました"
                : saveState === "error"
                  ? "履歴への保存に失敗しました(結果はこのまま表示されています)"
                  : null}
          </p>
        )}

        {sentences.length > 0 && (
          <div className="flex justify-center gap-2">
            <button
              type="button"
              onClick={() => setResultView("cards")}
              className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors ${
                resultView === "cards"
                  ? "bg-blue-500 text-white"
                  : "bg-gray-100 text-gray-600 hover:bg-gray-200"
              }`}
            >
              カード一覧
            </button>
            <button
              type="button"
              onClick={() => setResultView("shadowing")}
              className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors ${
                resultView === "shadowing"
                  ? "bg-blue-500 text-white"
                  : "bg-gray-100 text-gray-600 hover:bg-gray-200"
              }`}
            >
              シャドーイング用テキスト
            </button>
          </div>
        )}

        {resultView === "cards" ? (
          <SentenceList sentences={sentences} />
        ) : (
          <ShadowingSheet sentences={sentences} />
        )}
      </div>
    </main>
  );
}

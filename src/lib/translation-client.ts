// 画面から翻訳API(/api/translations)を呼ぶ。流れてくる知らせ(NDJSON)を1行ずつ読み、
// 進み具合を知らせながら、最後の結果を1つの形にまとめて返す。

import { MAX_TITLE_CHARS } from "@/lib/document-limits";
import type { TranslationEvent } from "@/lib/translation-events";

export type TranslationRequest =
  | { title: string; text: string }
  | { title: string; fileName: string; fileData: string };

export type TranslationDone = Extract<TranslationEvent, { type: "done" }>;

// 4xx・5xx の応答の本文。429 なら reason と required(必要な文字数)が入る
export type RejectedBody = { error?: string; reason?: string; required?: number };

export type TranslationOutcome =
  | { kind: "done"; result: TranslationDone }
  | { kind: "rejected"; status: number; body: RejectedBody }
  | { kind: "error"; error: string }
  // started: 200 を受け取ったあとに切れたか(受け取っていれば、翻訳は始まっていて最後まで進む)
  | { kind: "disconnected"; started: boolean };

const BROKEN_MESSAGE = "翻訳の途中で問題が起きました。時間をおいて、もう一度お試しください。";

// 引数: 送る内容、進み具合を受け取る関数(終わったチャンクの数、全体の数) / 返り値: 翻訳の結果
export async function requestTranslation(
  request: TranslationRequest,
  onProgress: (completed: number, total: number) => void
): Promise<TranslationOutcome> {
  let response: Response;
  try {
    response = await fetch("/api/translations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...request, title: request.title.slice(0, MAX_TITLE_CHARS) }),
    });
  } catch {
    return { kind: "disconnected", started: false };
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as RejectedBody;
    return { kind: "rejected", status: response.status, body };
  }
  if (!response.body) return { kind: "error", error: BROKEN_MESSAGE };

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  // 引数: 知らせ / 返り値: 結果が決まればその結果、まだなら null
  const handleEvent = (event: TranslationEvent): TranslationOutcome | null => {
    if (event.type === "start") onProgress(0, event.totalChunks);
    if (event.type === "progress") onProgress(event.completedChunks, event.totalChunks);
    if (event.type === "done") return { kind: "done", result: event };
    if (event.type === "error") return { kind: "error", error: event.error };
    return null;
  };
  // 引数: 結果 / 返り値: 同じ結果(読み残しを捨ててから返す)
  const finish = (outcome: TranslationOutcome): TranslationOutcome => {
    void reader.cancel().catch(() => {});
    return outcome;
  };

  while (true) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch {
      return { kind: "disconnected", started: true };
    }
    buffer += chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true });

    // 受信の区切りは行の区切りと一致しないので、改行まで届いた分だけを1行として読む
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const event = parseEvent(line);
      // 改行まで届いたのに読めない行は、壊れた知らせ
      if (!event) return finish({ kind: "error", error: BROKEN_MESSAGE });
      const outcome = handleEvent(event);
      if (outcome) return finish(outcome);
    }

    if (chunk.done) {
      // 改行のない最後の行は、途中で切れた可能性がある。読めなければ、通信が切れたとして扱う
      const event = buffer.trim() ? parseEvent(buffer) : null;
      return (event && handleEvent(event)) || { kind: "disconnected", started: true };
    }
  }
}

// 引数: 1行の文字列 / 返り値: 知らせ(JSON として読めない、形が違うときは null)
function parseEvent(line: string): TranslationEvent | null {
  try {
    const value: unknown = JSON.parse(line);
    if (typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string") {
      return value as TranslationEvent;
    }
    return null;
  } catch {
    return null;
  }
}

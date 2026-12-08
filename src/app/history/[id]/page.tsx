// 履歴詳細ページ。保存済みの教材1件の例文を表示し、削除ボタンを提供する。
// 翻訳中なら、終わるまで待つよう案内する(削除ボタンは出さない。終われば完了になるか、消えるため)。

import Link from "next/link";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { getDocumentWithSentences } from "@/lib/documents";
import { formatDateTimeJST } from "@/lib/format";
import DeleteDocumentButton from "@/components/DeleteDocumentButton";
import SentenceResultView from "@/components/SentenceResultView";

// 引数: params(URLの id を含む) / 返り値: 履歴詳細の画面(未ログイン時はログイン案内、存在しなければ404)
export default async function HistoryDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const documentId = Number(id);
  if (!Number.isInteger(documentId)) notFound();

  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) {
    return (
      <main className="min-h-screen py-12 px-4">
        <div className="max-w-3xl mx-auto text-center text-gray-500">
          <p>履歴を見るにはログインしてください。</p>
          <Link href="/" className="text-blue-600 hover:underline mt-2 inline-block">
            トップページに戻る
          </Link>
        </div>
      </main>
    );
  }

  const doc = await getDocumentWithSentences(session.user.id, documentId);
  if (!doc) notFound();

  const sentences = doc.sentences.map((s) => ({
    id: String(s.id),
    original: s.original,
    translation: s.translation,
  }));

  return (
    <main className="min-h-screen py-12 px-4">
      <div className="max-w-3xl mx-auto space-y-8">
        <Link href="/history" className="text-sm text-blue-600 hover:underline">
          ← 履歴一覧
        </Link>

        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">{doc.title}</h1>
            <p className="text-sm text-gray-500 mt-1">{formatDateTimeJST(doc.createdAt)}</p>
          </div>
          {doc.status === "complete" && <DeleteDocumentButton id={doc.id} />}
        </div>

        {doc.status === "translating" ? (
          <p className="bg-blue-50 border border-blue-200 text-blue-800 rounded-lg p-4">
            翻訳中です。終わると、ここに表示されます。しばらくたってから、ページを読み込み直してください。
          </p>
        ) : (
          <SentenceResultView sentences={sentences} />
        )}
      </div>
    </main>
  );
}

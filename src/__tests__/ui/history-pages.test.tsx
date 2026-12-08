// @vitest-environment jsdom -- DOM描画のテストのため
// 履歴の一覧と詳細で、翻訳中の教材の出し方を確かめる。
// ページは Server Component なので、関数を呼んで返ってきた画面を描画する。ログインと DB は偽物にする。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { DocumentDetail, DocumentSummary } from "@/lib/documents";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  listDocuments: vi.fn(),
  getDocumentWithSentences: vi.fn(),
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock("@/lib/documents", () => ({
  listDocuments: mocks.listDocuments,
  getDocumentWithSentences: mocks.getDocumentWithSentences,
}));
vi.mock("@/components/DeleteDocumentButton", () => ({
  default: () => <button>削除</button>,
}));
vi.mock("@/components/SentenceResultView", () => ({
  default: ({ sentences }: { sentences: { original: string }[] }) => (
    <ul>
      {sentences.map((s) => (
        <li key={s.original}>{s.original}</li>
      ))}
    </ul>
  ),
}));

import HistoryPage from "@/app/history/page";
import HistoryDetailPage from "@/app/history/[id]/page";

const CREATED_AT = "2026-12-01T03:00:00.000Z";

// 引数: 上書きする項目 / 返り値: 一覧の1件
const summary = (over: Partial<DocumentSummary>): DocumentSummary => ({
  id: 1,
  title: "t",
  sourceType: "paste",
  createdAt: CREATED_AT,
  sentenceCount: 0,
  status: "complete",
  ...over,
});
// 引数: 上書きする項目 / 返り値: 詳細の1件
const detail = (over: Partial<DocumentDetail>): DocumentDetail => ({
  id: 5,
  title: "My doc",
  sourceType: "paste",
  createdAt: CREATED_AT,
  status: "complete",
  sentences: [{ id: 1, original: "Hello.", translation: "こんにちは。" }],
  ...over,
});
// 引数: id / 返り値: 詳細ページの画面
const detailPage = async (id: string) => HistoryDetailPage({ params: Promise.resolve({ id }) });

beforeEach(() => {
  mocks.getSession.mockResolvedValue({ user: { id: "u1" } });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("履歴の一覧", () => {
  it("翻訳中は文の数の代わりに「翻訳中」と出し、完了は文の数を出す", async () => {
    mocks.listDocuments.mockResolvedValue([
      summary({ id: 2, title: "Running", status: "translating", sentenceCount: 0 }),
      summary({ id: 1, title: "Done", status: "complete", sentenceCount: 12 }),
    ]);
    render(await HistoryPage());

    const running = screen.getByText("Running").closest("a")!;
    expect(running.textContent).toContain("翻訳中");
    expect(running.textContent).not.toContain("0文");
    const done = screen.getByText("Done").closest("a")!;
    expect(done.textContent).toContain("12文");
    expect(done.textContent).not.toContain("翻訳中");
  });
});

describe("履歴の詳細", () => {
  it("翻訳中なら、待つよう案内し、削除ボタンと文の一覧は出さない", async () => {
    mocks.getDocumentWithSentences.mockResolvedValue(detail({ status: "translating", sentences: [] }));
    render(await detailPage("5"));

    expect(screen.getByText(/翻訳中です。終わると、ここに表示されます/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "削除" })).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("完了なら、文の一覧と削除ボタンを出す", async () => {
    mocks.getDocumentWithSentences.mockResolvedValue(detail({}));
    render(await detailPage("5"));

    expect(screen.getByText("Hello.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "削除" })).toBeTruthy();
    expect(screen.queryByText(/翻訳中です/)).toBeNull();
  });
});

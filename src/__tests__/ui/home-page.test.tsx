// @vitest-environment jsdom -- DOM描画のテストのため
// ホーム画面(app/page)の翻訳フローをテストする。
// 翻訳API(/api/translations)を偽物にし、流れてくる知らせごとの表示・断られたときの案内・通信が切れたときの案内を確かめる。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { TranslationEvent } from "@/lib/translation-events";
import type { UsageInfo } from "@/types";

const mocks = vi.hoisted(() => ({
  session: { data: null as null | { user: { id: string } } },
  usage: null as UsageInfo | null,
  refresh: vi.fn(),
  fetchUsage: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: mocks.session.data, isPending: false }),
}));
vi.mock("@/components/UsageProvider", () => ({
  useUsage: () => ({ usage: mocks.usage, refresh: mocks.refresh }),
  fetchUsage: mocks.fetchUsage,
}));

import Home from "@/app/page";

type Call = { url: string; body: Record<string, unknown> };
let calls: Call[];
let handler: () => Response | Promise<Response>;

// 引数: 応答本文, ステータス / 返り値: JSON の Response
const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// 引数: 流す知らせ、最後をどう終えるか(close: 閉じる / error: 通信が切れる) / 返り値: NDJSON の 200 の Response
const stream = (events: TranslationEvent[], end: "close" | "error" = "close") =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        for (const event of events) controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        if (end === "error") controller.error(new TypeError("network error"));
        else controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "application/x-ndjson" } }
  );

// 引数: done の知らせの一部 / 返り値: 3文を翻訳し終えた done の知らせ(上書きした項目を反映)
const done = (overrides: Partial<Extract<TranslationEvent, { type: "done" }>> = {}): TranslationEvent => ({
  type: "done",
  status: "complete",
  sentences: [1, 2, 3].map((n) => ({ original: `Sentence ${n}.`, translation: `文${n}。` })),
  failedChunks: 0,
  notProcessed: 0,
  documentId: null,
  saveFailed: false,
  ...overrides,
});
const START: TranslationEvent = { type: "start", totalChunks: 3 };

// 引数: 残りの文字数 / 返り値: 未ログインのテスト用 UsageInfo
const usage = (remaining: number): UsageInfo => ({
  loggedIn: false,
  capabilities: { tts: false },
  translate: { remaining, limit: 12_000, minCharge: 500, constrainedBy: "personal", resetAt: "2026-10-16T00:00:00.000Z" },
});

beforeEach(() => {
  calls = [];
  handler = () => stream([START, done()]);
  mocks.session.data = null;
  mocks.usage = null;
  mocks.fetchUsage.mockResolvedValue(null);
  mocks.refresh.mockResolvedValue(null);
  sessionStorage.clear();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(init.body as string) : {} });
      if (url === "/api/translations") return handler();
      throw new Error(`unexpected fetch: ${url}`);
    })
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  mocks.fetchUsage.mockReset();
  mocks.refresh.mockReset();
});

const TEXT = "Hello there. This is a sample text.";
// 引数: 貼り付けるテキスト(既定 TEXT) / 返り値: なし(テキスト入力して処理ボタンを押す)
const submit = (text = TEXT) => {
  fireEvent.click(screen.getByRole("button", { name: "テキストを貼り付け" }));
  fireEvent.change(screen.getByPlaceholderText(/英文をここに貼り付けてください/), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "このテキストを処理する" }));
};

describe("ホーム画面: 送る内容", () => {
  it("貼り付けたテキストは、翻訳APIを1回だけ呼び、題名(先頭40字)と本文を送る", async () => {
    render(<Home />);
    submit();
    await screen.findByText("Extracted Sentences (3)");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({ url: "/api/translations", body: { title: TEXT.slice(0, 40), text: TEXT } });
  });

  it("ファイルは、ファイル名を題名にして、中身を base64 で送る", async () => {
    const { container } = render(<Home />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["Hello."], "notes.txt", { type: "text/plain" });
    // jsdom の File には arrayBuffer がないので、中身を返す関数を足す
    Object.defineProperty(file, "arrayBuffer", { value: async () => new TextEncoder().encode("Hello.").buffer });
    fireEvent.change(input, { target: { files: [file] } });
    await screen.findByText("Extracted Sentences (3)");
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toEqual({ title: "notes.txt", fileName: "notes.txt", fileData: btoa("Hello.") });
  });
});

describe("ホーム画面: 最後まで翻訳できたとき", () => {
  it("ログイン済みで保存されたら、結果と「履歴に保存しました」を出す", async () => {
    mocks.session.data = { user: { id: "u1" } };
    handler = () => stream([START, { type: "progress", completedChunks: 1, totalChunks: 3 }, done({ documentId: 7 })]);
    render(<Home />);
    submit();
    expect(await screen.findByText("履歴に保存しました")).toBeTruthy();
    expect(screen.getByText("Extracted Sentences (3)")).toBeTruthy();
    expect(screen.getByText("文2。")).toBeTruthy();
  });

  it("未ログイン: 結果を出し、ログインを案内する", async () => {
    render(<Home />);
    submit();
    expect(await screen.findByText("ログインすると処理結果が履歴として保存されます")).toBeTruthy();
    expect(screen.getByText("Extracted Sentences (3)")).toBeTruthy();
  });

  it("保存に失敗しても、翻訳結果はそのまま表示する", async () => {
    mocks.session.data = { user: { id: "u1" } };
    handler = () => stream([START, done({ saveFailed: true })]);
    render(<Home />);
    submit();
    expect(await screen.findByText(/履歴への保存に失敗しました/)).toBeTruthy();
    expect(screen.getByText("Extracted Sentences (3)")).toBeTruthy();
  });

  it("終わったら、残りの表示を更新する", async () => {
    render(<Home />);
    submit();
    await screen.findByText("Extracted Sentences (3)");
    expect(mocks.refresh).toHaveBeenCalled();
  });
});

describe("ホーム画面: 翻訳中の進み具合", () => {
  it("progress の知らせで、% と終わったチャンクの数を出す", async () => {
    let finish!: () => void;
    handler = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode(`${JSON.stringify(START)}\n`));
            controller.enqueue(
              encoder.encode(`${JSON.stringify({ type: "progress", completedChunks: 1, totalChunks: 3 })}\n`)
            );
            finish = () => {
              controller.enqueue(encoder.encode(`${JSON.stringify(done())}\n`));
              controller.close();
            };
          },
        }),
        { status: 200 }
      );
    render(<Home />);
    submit();
    expect(await screen.findByText("Translating... 33% (1/3 chunks)")).toBeTruthy();
    expect(screen.getByRole("button", { name: "このテキストを処理する" })).toHaveProperty("disabled", true);
    finish();
    expect(await screen.findByText("Extracted Sentences (3)")).toBeTruthy();
  });
});

describe("ホーム画面: 最後まで翻訳できなかったとき(一部が抜けた結果は保存しない)", () => {
  it("failed: 失敗したチャンクの数を出し、翻訳できた分は表示する", async () => {
    mocks.session.data = { user: { id: "u1" } };
    handler = () => stream([START, done({ status: "failed", failedChunks: 1 })]);
    render(<Home />);
    submit();
    const msg = await screen.findByText(/1個のチャンクを翻訳できませんでした/);
    expect(msg.textContent).toContain("履歴には保存されません");
    expect(screen.getByText("Extracted Sentences (3)")).toBeTruthy();
    expect(screen.queryByText("履歴に保存しました")).toBeNull();
  });

  it("aborted: 続けて失敗して中断したことと、処理しなかった数を出す", async () => {
    handler = () => stream([START, done({ status: "aborted", failedChunks: 3, notProcessed: 2, sentences: [] })]);
    render(<Home />);
    submit();
    const msg = await screen.findByText(/3個のチャンクを翻訳できませんでした/);
    expect(msg.textContent).toContain("残り2個は処理していません");
    expect(msg.textContent).not.toContain("翻訳できた分は表示しています");
  });

  it("incomplete: 時間がかかりすぎて止めたことと、短く分けるよう案内する", async () => {
    handler = () => stream([START, done({ status: "incomplete", notProcessed: 1 })]);
    render(<Home />);
    submit();
    const msg = await screen.findByText(/時間がかかりすぎたため、途中で翻訳を止めました/);
    expect(msg.textContent).toContain("残り1個は処理していません");
    expect(msg.textContent).toContain("文章を短く分けて");
    expect(screen.getByText("Extracted Sentences (3)")).toBeTruthy();
  });

  it("error の知らせ: その文言を出す", async () => {
    handler = () => stream([START, { type: "error", error: "翻訳の途中で問題が起きました。" }]);
    render(<Home />);
    submit();
    expect(await screen.findByText("翻訳の途中で問題が起きました。")).toBeTruthy();
    expect(screen.queryByText(/Extracted Sentences/)).toBeNull();
  });
});

describe("ホーム画面: 翻訳を始める前に断られたとき", () => {
  it("上限(429): 必要な文字数と今日の残りから、「翻訳を始めませんでした」の案内を出す", async () => {
    handler = () => json({ error: "本日の利用上限に達しました。", reason: "personal", required: 3_000 }, 429);
    mocks.fetchUsage.mockResolvedValue(usage(1_200));
    render(<Home />);
    submit();
    const msg = await screen.findByText(/翻訳を始めませんでした/);
    expect(msg.textContent).toContain("3,000文字");
    expect(msg.textContent).toContain("1,200文字");
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("上限(429)で残りを取得できなければ、サーバーの文言を出す", async () => {
    handler = () => json({ error: "本日の利用上限に達しました。", reason: "personal", required: 3_000 }, 429);
    render(<Home />);
    submit();
    expect(await screen.findByText("本日の利用上限に達しました。")).toBeTruthy();
  });

  it("混み合い(429 busy): サーバーの文言を出す", async () => {
    handler = () => json({ error: "現在、アクセスが集中しています。", reason: "busy" }, 429);
    render(<Home />);
    submit();
    expect(await screen.findByText("現在、アクセスが集中しています。")).toBeTruthy();
    expect(mocks.fetchUsage).not.toHaveBeenCalled();
  });

  it("長すぎる(413): サーバーの文言を出す", async () => {
    handler = () => json({ error: "文章が長すぎます。", reason: "too_long", maxChars: 30_000 }, 413);
    render(<Home />);
    submit();
    expect(await screen.findByText("文章が長すぎます。")).toBeTruthy();
  });

  it("応答が壊れていても(JSONでなくても)、既定の案内を出す", async () => {
    handler = () => new Response("not json", { status: 500 });
    render(<Home />);
    submit();
    expect(await screen.findByText(/翻訳を始められませんでした/)).toBeTruthy();
  });
});

describe("ホーム画面: 通信が切れたとき", () => {
  it("ログイン中で翻訳が始まっていたら、あとで履歴を見るよう案内し、履歴へのリンクを出す", async () => {
    mocks.session.data = { user: { id: "u1" } };
    handler = () => stream([START, { type: "progress", completedChunks: 1, totalChunks: 3 }], "error");
    render(<Home />);
    submit();
    expect(await screen.findByText(/最後まで翻訳できれば自動で履歴に保存されます/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "履歴を見る" }).getAttribute("href")).toBe("/history");
  });

  it("done の前にストリームが閉じたときも、同じように案内する", async () => {
    mocks.session.data = { user: { id: "u1" } };
    handler = () => stream([START]);
    render(<Home />);
    submit();
    expect(await screen.findByText(/最後まで翻訳できれば自動で履歴に保存されます/)).toBeTruthy();
  });

  it("未ログイン: 結果を受け取れなかったことと、接続の確認を案内する(履歴は案内しない)", async () => {
    handler = () => stream([START], "error");
    render(<Home />);
    submit();
    expect(await screen.findByText(/結果を受け取れませんでした/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "履歴を見る" })).toBeNull();
  });

  it("翻訳が始まる前に切れたら(応答がない)、ログイン中でも履歴は案内しない", async () => {
    mocks.session.data = { user: { id: "u1" } };
    handler = () => Promise.reject(new TypeError("Failed to fetch"));
    render(<Home />);
    submit();
    expect(await screen.findByText(/結果を受け取れませんでした/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "履歴を見る" })).toBeNull();
  });
});

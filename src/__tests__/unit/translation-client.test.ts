// 画面から翻訳APIを呼ぶ関数(requestTranslation)のテスト。
// fetch を偽物にし、NDJSON の読み取り(行が受信の区切りをまたぐ場合など)と、結果の分け方を確かめる。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestTranslation } from "@/lib/translation-client";

let respond: () => Response | Promise<Response>;
let sentBody: Record<string, unknown> | null;

// 引数: 受信の区切りごとの文字列、最後をどう終えるか / 返り値: 200 の Response
const chunked = (parts: string[], end: "close" | "error" = "close") =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        for (const part of parts) controller.enqueue(encoder.encode(part));
        if (end === "error") controller.error(new TypeError("network error"));
        else controller.close();
      },
    }),
    { status: 200 }
  );

const DONE_LINE = JSON.stringify({
  type: "done",
  status: "complete",
  sentences: [{ original: "Hi.", translation: "こんにちは。" }],
  failedChunks: 0,
  notProcessed: 0,
  documentId: 5,
  saveFailed: false,
});

beforeEach(() => {
  sentBody = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(init?.body as string);
      return respond();
    })
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("requestTranslation: NDJSON の読み取り", () => {
  it("1行が受信の区切りをまたいでも、正しく読む", async () => {
    respond = () =>
      chunked(['{"type":"sta', 'rt","totalChunks":2}\n{"type":"progress","completedChunks":1,', '"totalChunks":2}\n', `${DONE_LINE}\n`]);
    const progress: [number, number][] = [];
    const outcome = await requestTranslation({ title: "t", text: "x" }, (c, t) => progress.push([c, t]));
    expect(progress).toEqual([[0, 2], [1, 2]]);
    expect(outcome).toMatchObject({ kind: "done", result: { documentId: 5 } });
  });

  it("1回の受信に複数行が入っていても、全部読む", async () => {
    respond = () => chunked([`{"type":"start","totalChunks":1}\n{"type":"ping"}\n${DONE_LINE}\n`]);
    const outcome = await requestTranslation({ title: "t", text: "x" }, () => {});
    expect(outcome.kind).toBe("done");
  });

  it("最後の行に改行がなくても読む", async () => {
    respond = () => chunked([`{"type":"start","totalChunks":1}\n`, DONE_LINE]);
    const outcome = await requestTranslation({ title: "t", text: "x" }, () => {});
    expect(outcome.kind).toBe("done");
  });

  it("日本語が受信の区切りで割れても、文字化けしない", async () => {
    const bytes = new TextEncoder().encode(`${DONE_LINE}\n`);
    const cut = bytes.indexOf(0xe3) + 1; // 「こ」の1バイト目の直後で切る
    respond = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes.slice(0, cut));
            controller.enqueue(bytes.slice(cut));
            controller.close();
          },
        }),
        { status: 200 }
      );
    const outcome = await requestTranslation({ title: "t", text: "x" }, () => {});
    expect(outcome).toMatchObject({ kind: "done", result: { sentences: [{ translation: "こんにちは。" }] } });
  });

  it("改行が CRLF(Windows 式)でも読む", async () => {
    respond = () => chunked([`{"type":"start","totalChunks":1}\r\n${DONE_LINE}\r\n`]);
    const outcome = await requestTranslation({ title: "t", text: "x" }, () => {});
    expect(outcome.kind).toBe("done");
  });

  it("JSON だがオブジェクトでない行(null など)は、壊れた知らせとして返す", async () => {
    respond = () => chunked(["null\n"]);
    const outcome = await requestTranslation({ title: "t", text: "x" }, () => {});
    expect(outcome.kind).toBe("error");
  });

  it("start より前に error が届いても、その文言を返す", async () => {
    const progress: number[] = [];
    respond = () => chunked(['{"type":"error","error":"だめでした"}\n', '{"type":"start","totalChunks":1}\n']);
    const outcome = await requestTranslation({ title: "t", text: "x" }, (c) => progress.push(c));
    expect(outcome).toEqual({ kind: "error", error: "だめでした" });
    expect(progress).toEqual([]);
  });

  it("改行まで届いた行が壊れていたら、エラーとして返す", async () => {
    respond = () => chunked(["not json\n"]);
    const outcome = await requestTranslation({ title: "t", text: "x" }, () => {});
    expect(outcome.kind).toBe("error");
  });

  it("error の知らせは、その文言のまま返す", async () => {
    respond = () => chunked(['{"type":"error","error":"問題が起きました"}\n']);
    const outcome = await requestTranslation({ title: "t", text: "x" }, () => {});
    expect(outcome).toEqual({ kind: "error", error: "問題が起きました" });
  });
});

describe("requestTranslation: 通信が切れたとき", () => {
  it("最後の行が途中で切れたまま閉じたら、エラーではなく切れたとして返す(もう一度送らせない)", async () => {
    respond = () => chunked(['{"type":"start","totalChunks":1}\n', DONE_LINE.slice(0, 40)]);
    expect(await requestTranslation({ title: "t", text: "x" }, () => {})).toEqual({
      kind: "disconnected",
      started: true,
    });
  });

  it("200 で中身が空のまま閉じたら、始まったあとに切れたとして返す", async () => {
    respond = () => chunked([]);
    expect(await requestTranslation({ title: "t", text: "x" }, () => {})).toEqual({
      kind: "disconnected",
      started: true,
    });
  });

  it("done の前に読めなくなったら、始まったあとに切れたとして返す", async () => {
    respond = () => chunked(['{"type":"start","totalChunks":3}\n'], "error");
    expect(await requestTranslation({ title: "t", text: "x" }, () => {})).toEqual({
      kind: "disconnected",
      started: true,
    });
  });

  it("done の前にストリームが閉じても、始まったあとに切れたとして返す", async () => {
    respond = () => chunked(['{"type":"start","totalChunks":3}\n']);
    expect(await requestTranslation({ title: "t", text: "x" }, () => {})).toEqual({
      kind: "disconnected",
      started: true,
    });
  });

  it("応答が届く前に失敗したら、始まる前に切れたとして返す", async () => {
    respond = () => Promise.reject(new TypeError("Failed to fetch"));
    expect(await requestTranslation({ title: "t", text: "x" }, () => {})).toEqual({
      kind: "disconnected",
      started: false,
    });
  });
});

describe("requestTranslation: 断られたとき・送る内容", () => {
  it("4xx は、ステータスと本文を返す", async () => {
    respond = () => new Response(JSON.stringify({ error: "上限", reason: "personal", required: 900 }), { status: 429 });
    expect(await requestTranslation({ title: "t", text: "x" }, () => {})).toEqual({
      kind: "rejected",
      status: 429,
      body: { error: "上限", reason: "personal", required: 900 },
    });
  });

  it("本文が JSON でなければ、空の本文として返す", async () => {
    respond = () => new Response("oops", { status: 500 });
    expect(await requestTranslation({ title: "t", text: "x" }, () => {})).toEqual({
      kind: "rejected",
      status: 500,
      body: {},
    });
  });

  it("題名は 200 字で切って送る(長いファイル名で 400 にならないように)", async () => {
    respond = () => chunked([`${DONE_LINE}\n`]);
    await requestTranslation({ title: "a".repeat(250), fileName: "x.pdf", fileData: "AA==" }, () => {});
    expect(sentBody).toEqual({ title: "a".repeat(200), fileName: "x.pdf", fileData: "AA==" });
  });
});

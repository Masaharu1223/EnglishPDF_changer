// Claude呼び出し(processChunk)、出力上限(maxTokensFor)、文章の分割(splitIntoChunks)、認証の設定をテストする。
// Anthropic SDK は偽物に差し替え、課金されたかもしれない失敗とそうでない失敗の区別を確かめる。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  // 環境変数に API キーがあっても使われないことを確かめるため、わざと入れておく
  process.env.ANTHROPIC_API_KEY = "test-key-that-must-not-be-used";
  class APIConnectionError extends Error {}
  return {
    create: vi.fn(),
    APIConnectionError,
    clientOptions: [] as unknown[],
    oidcFederationProvider: vi.fn(),
    getVercelOidcToken: vi.fn(),
  };
});
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    static APIConnectionError = mocks.APIConnectionError;
    messages = { create: mocks.create };
    constructor(options: unknown) {
      mocks.clientOptions.push(options);
    }
  },
}));
vi.mock("@anthropic-ai/sdk/lib/credentials/oidc-federation", () => ({
  oidcFederationProvider: mocks.oidcFederationProvider,
}));
vi.mock("@vercel/oidc", () => ({ getVercelOidcToken: mocks.getVercelOidcToken }));

import { ClaudeResponseError, cleanText, maxTokensFor, processChunk, splitIntoChunks } from "@/lib/llm";

// 引数: 上書きするフィールド / 返り値: Claudeの正常応答を模した偽物
const response = (over: Record<string, unknown> = {}) => ({
  stop_reason: "tool_use",
  usage: { input_tokens: 100, output_tokens: 50 },
  content: [{ type: "tool_use", input: { sentences: [{ original: "Hi.", translation: "やあ。" }] } }],
  ...over,
});

beforeEach(() => vi.spyOn(console, "info").mockImplementation(() => {}));
afterEach(() => {
  vi.restoreAllMocks();
  mocks.create.mockReset();
});

describe("processChunk: 課金されたかもしれない失敗は、返却させない", () => {
  it("接続の失敗・タイムアウトは ClaudeResponseError(サーバー側で生成と課金が進んでいるかもしれない)", async () => {
    mocks.create.mockRejectedValue(new mocks.APIConnectionError("timeout"));
    await expect(processChunk("Hello.")).rejects.toBeInstanceOf(ClaudeResponseError);
  });

  it("応答を受け取ったあとの想定外の例外(usage が無いなど)も ClaudeResponseError", async () => {
    mocks.create.mockResolvedValue({ stop_reason: "tool_use", content: [] });
    await expect(processChunk("Hello.")).rejects.toBeInstanceOf(ClaudeResponseError);
  });

  it("中断の合図で打ち切られたら ClaudeResponseError(生成と課金が進んでいるかもしれない)", async () => {
    const controller = new AbortController();
    controller.abort();
    mocks.create.mockRejectedValue(new Error("Request was aborted."));
    await expect(processChunk("Hello.", { signal: controller.signal })).rejects.toBeInstanceOf(
      ClaudeResponseError
    );
  });

  it("中断されていない合図を渡しても、Claude が断った失敗は今までどおり普通の Error(未課金)", async () => {
    const controller = new AbortController();
    mocks.create.mockRejectedValue(new Error("overloaded"));
    const error = await processChunk("Hello.", { signal: controller.signal }).catch((e) => e);
    expect(error).not.toBeInstanceOf(ClaudeResponseError);
    expect(mocks.create.mock.calls[0][1]).toEqual({ signal: controller.signal });
  });
});

describe("maxTokensFor(出力の上限を chunk の長さに合わせる)", () => {
  it("短い chunk には小さい上限、長い chunk でも 8192 を超えない", () => {
    expect(maxTokensFor("a".repeat(10))).toBeLessThan(1_000);
    expect(maxTokensFor("a".repeat(1_500))).toBeGreaterThan(maxTokensFor("a".repeat(10)));
    expect(maxTokensFor("a".repeat(100_000))).toBe(8_192);
  });

  it("実測(出力は約1.2トークン/文字)に対して約1.7倍の余裕があり、予約の見積もりを大きく超えない", () => {
    const MEASURED_TOKENS_PER_CHAR = 1.2;
    for (const n of [200, 680, 1_500, 2_000]) {
      const max = maxTokensFor("a".repeat(n));
      expect(max).toBeGreaterThanOrEqual(n * MEASURED_TOKENS_PER_CHAR * 1.5);
      expect(max).toBeLessThanOrEqual(n * MEASURED_TOKENS_PER_CHAR * 2.5 + 300);
    }
  });
});

describe("processChunk", () => {
  it("成功: 文のペアを返し、chunk に合わせた max_tokens で呼ぶ", async () => {
    mocks.create.mockResolvedValue(response());
    expect(await processChunk("Hello.")).toEqual([{ original: "Hi.", translation: "やあ。" }]);
    expect(mocks.create.mock.calls[0][0].max_tokens).toBe(maxTokensFor("Hello."));
    expect(mocks.create.mock.calls[0][0].max_tokens).toBeLessThan(8_192);
  });

  it.each([
    ["tool_use がない", response({ content: [{ type: "text", text: "no" }] })],
    ["sentences が配列でない", response({ content: [{ type: "tool_use", input: {} }] })],
    ["出力が上限で途中で切れた", response({ stop_reason: "max_tokens" })],
  ])("Claudeが応答したあとの失敗(%s)は ClaudeResponseError(課金済みなので返却してはいけない)", async (_n, res) => {
    mocks.create.mockResolvedValue(res);
    await expect(processChunk("Hello.")).rejects.toBeInstanceOf(ClaudeResponseError);
  });

  it("Claudeが拒否した失敗(4xx/5xx・レート制限など)は ClaudeResponseError ではない(課金されていないので返却してよい)", async () => {
    mocks.create.mockRejectedValue(new Error("529 overloaded"));
    const err = await processChunk("Hello.").catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(ClaudeResponseError);
  });

  it("認証の失敗(トークンを交換できない)は ClaudeResponseError ではない(Claude に依頼する前なので未課金)", async () => {
    mocks.create.mockRejectedValue(new Error("Token exchange failed with status 401"));
    const err = await processChunk("Hello.").catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(ClaudeResponseError);
  });
});

// この describe の中のテストは、書いた順に動くことを前提にしている。
// 認証の設定は、最初に成功したときに1回だけ作られて、そのあとは使い回されるため。
describe("Claude の認証: API キーではなく OIDC フェデレーションを使う", () => {
  type Credentials = (opts?: { forceRefresh?: boolean }) => Promise<unknown>;
  // 引数: なし / 返り値: SDK のクライアントに渡された、アクセストークンを用意する関数
  const credentials = () => (mocks.clientOptions[0] as { credentials: Credentials }).credentials;

  afterEach(() => vi.unstubAllEnvs());

  it("クライアントは1回だけ作り、API キーと authToken に null を明示する(環境変数の API キーに負けない)", () => {
    expect(mocks.clientOptions).toHaveLength(1);
    expect(mocks.clientOptions[0]).toMatchObject({
      apiKey: null,
      authToken: null,
      baseURL: "https://api.anthropic.com",
    });
    expect(credentials()).toBeTypeOf("function");
  });

  it("ルールの ID がなければ、何が足りないか分かるエラーで失敗し、交換の設定は作らない", async () => {
    vi.stubEnv("ANTHROPIC_FEDERATION_RULE_ID", "");
    vi.stubEnv("ANTHROPIC_ORGANIZATION_ID", "org-test");
    await expect(credentials()()).rejects.toThrow("ANTHROPIC_FEDERATION_RULE_ID is not set");
    expect(mocks.oidcFederationProvider).not.toHaveBeenCalled();
  });

  it("ID がそろっていれば、その値と Vercel の ID トークンで交換し、アクセストークンを返す", async () => {
    vi.stubEnv("ANTHROPIC_FEDERATION_RULE_ID", "fdrl_test");
    vi.stubEnv("ANTHROPIC_ORGANIZATION_ID", "org-test");
    vi.stubEnv("ANTHROPIC_SERVICE_ACCOUNT_ID", "svac_test");
    const provider = vi.fn().mockResolvedValue({ token: "access-token", expiresAt: 1_800_000_000 });
    mocks.oidcFederationProvider.mockReturnValue(provider);
    mocks.getVercelOidcToken.mockResolvedValue("vercel-jwt");

    await expect(credentials()({ forceRefresh: true })).resolves.toEqual({
      token: "access-token",
      expiresAt: 1_800_000_000,
    });
    expect(provider).toHaveBeenCalledWith({ forceRefresh: true });

    const config = mocks.oidcFederationProvider.mock.calls[0][0];
    expect(config).toMatchObject({
      federationRuleId: "fdrl_test",
      organizationId: "org-test",
      serviceAccountId: "svac_test",
      baseURL: "https://api.anthropic.com",
    });
    await expect(config.identityTokenProvider()).resolves.toBe("vercel-jwt");

    // 2回目からは、交換の設定を作り直さずに使い回す
    await credentials()();
    expect(mocks.oidcFederationProvider).toHaveBeenCalledTimes(1);
    expect(provider).toHaveBeenCalledTimes(2);
  });
});

describe("splitIntoChunks: 句読点のない長い文章でも、サーバーが受け付ける長さに収める", () => {
  // 引数: 単語数 / 返り値: "word0 word1 ..." の形で単語を空白でつないだ文字列
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");

  it("句読点がない長文は、空白の位置で最大文字数に収まるように分け、単語を欠かさない", () => {
    const text = words(1_000);
    const chunks = splitIntoChunks(cleanText(text));
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(1_501);
    expect(chunks.join(" ")).toBe(text);
  });

  it("空白もない超長文は、最大文字数で強制的に分ける(2,000文字を超えるチャンクを作らない)", () => {
    const chunks = splitIntoChunks("a".repeat(4_000));
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(1_501);
    expect(chunks.join("")).toBe("a".repeat(4_000));
  });

  it("通常の文章の分け方は変わらない(文の途中で切らない)", () => {
    const sentence = "This is a normal sentence.";
    const text = Array.from({ length: 200 }, () => sentence).join(" ");
    const chunks = splitIntoChunks(text);
    for (const c of chunks) expect(c.endsWith(".")).toBe(true);
    expect(chunks.join(" ")).toBe(text);
  });
});

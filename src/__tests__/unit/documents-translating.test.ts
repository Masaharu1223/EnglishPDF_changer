// 翻訳中の行を作る関数(createTranslatingDocument)のテスト。DB は偽物にする。
// 古い行の後片付けに失敗しても、行の作成には進むことを確かめる(後片付けで翻訳を止めないため)。
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn() }));

vi.mock("@/lib/db", () => ({
  getPool: () => ({ connect: async () => ({ query: mocks.query, release: () => {} }) }),
}));

import { createTranslatingDocument } from "@/lib/documents";

const INPUT = { userId: "u1", title: "t", sourceType: "paste" as const, rawText: "Hello." };

afterEach(() => {
  vi.restoreAllMocks();
  mocks.query.mockReset();
});

describe("createTranslatingDocument", () => {
  it("古い翻訳中の行の後片付けに失敗しても、ログを出して行を作る", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("delete from documents")) throw new Error("db down");
      if (sql.includes("insert into documents")) return { rows: [{ id: 11 }] };
      return { rows: [] };
    });

    expect(await createTranslatingDocument(INPUT)).toBe(11);
    expect(console.error).toHaveBeenCalledWith("Failed to prune stale translating documents:", expect.any(Error));
    expect(mocks.query).toHaveBeenCalledWith("ROLLBACK");
  });

  it("後片付けは、その人の、6分を過ぎた翻訳中の行だけを対象にする", async () => {
    mocks.query.mockImplementation(async (sql: string) =>
      sql.includes("insert into documents") ? { rows: [{ id: 12 }] } : { rows: [] }
    );
    await createTranslatingDocument(INPUT);
    const prune = mocks.query.mock.calls.find(([sql]) => String(sql).includes("delete from documents"));
    expect(prune?.[0]).toContain("status = 'translating'");
    expect(prune?.[0]).toContain("created_at <=");
    expect(prune?.[1]).toEqual(["u1", 360]);
  });
});

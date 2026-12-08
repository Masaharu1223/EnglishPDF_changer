// 本物のPostgres(Neonのテスト用ブランチ)で、履歴の「翻訳中」の行の作成・完了・削除・見え方を確かめる統合テスト。
// アプリと同じ app_user で接続し、行レベルセキュリティと列の権限が効くことも確かめる。
// DATABASE_URL_TEST_OWNER が未設定なら、このファイルのテストは飛ばされる。

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "@neondatabase/serverless";
import { randomUUID } from "node:crypto";
import { resolveTestDb } from "./db-env";

const db = resolveTestDb();

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

describe.skipIf(!db)("documents.status(本物のPostgres)", () => {
  let owner: Pool;
  let app: Pool;
  let documents: typeof import("@/lib/documents");
  let dbModule: typeof import("@/lib/db");
  const originalAppUrl = process.env.DATABASE_URL_APP;
  const createdUsers: string[] = [];

  const SENTENCES = [
    { position: 0, original: "Hello.", translation: "こんにちは。" },
    { position: 1, original: "Bye.", translation: "さようなら。" },
  ];

  // 引数: なし / 返り値: 作ったテスト用ユーザーのID
  const createUser = async () => {
    const id = `test-${randomUUID()}`;
    await owner.query(
      `insert into users (id, name, email, "emailVerified") values ($1, 'test', $2, true)`,
      [id, `${randomUUID()}@example.com`]
    );
    createdUsers.push(id);
    return id;
  };
  // 引数: ユーザーID / 返り値: 作った翻訳中の文書のID
  const startDoc = (userId: string) =>
    documents.createTranslatingDocument({ userId, title: "t", sourceType: "paste", rawText: "Hello. Bye." });
  // 引数: 文書ID / 返り値: 所有者ロールで直接読んだ行(なければ undefined)
  const row = async (id: number) =>
    (await owner.query("select status from documents where id = $1", [id])).rows[0] as
      | { status: string }
      | undefined;
  // 引数: 文書ID / 返り値: その文書の文の数
  const sentenceCount = async (id: number) =>
    (await owner.query("select count(*)::int as n from sentences where document_id = $1", [id])).rows[0].n;
  // 引数: 文書ID、何秒前にずらすか / 返り値: なし(所有者ロールで created_at を過去にずらす)
  const ageBy = (id: number, seconds: number) =>
    owner.query("update documents set created_at = now() - make_interval(secs => $2) where id = $1", [
      id,
      seconds,
    ]);
  // 引数: ユーザーID、そのユーザーとして流す SQL と値 / 返り値: 結果(app_user で、RLS を効かせて流す)
  const asUser = async (userId: string, sql: string, values: unknown[]) => {
    const client = await app.connect();
    try {
      await client.query("BEGIN");
      await client.query("select set_config('app.user_id', $1, true)", [userId]);
      const result = await client.query(sql, values);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  };

  beforeAll(async () => {
    process.env.DATABASE_URL_APP = db!.appUrl;
    owner = new Pool({ connectionString: db!.ownerUrl });
    app = new Pool({ connectionString: db!.appUrl });
    documents = await import("@/lib/documents");
    dbModule = await import("@/lib/db");
  });

  afterAll(async () => {
    if (createdUsers.length > 0) {
      await owner.query("delete from users where id = any($1)", [createdUsers]);
    }
    await owner.end();
    await app.end();
    await dbModule.getPool().end();
    process.env.DATABASE_URL_APP = originalAppUrl;
  });

  it("今までの保存(saveDocument)で作った行は complete になる", async () => {
    const userId = await createUser();
    const id = await documents.saveDocument({
      userId,
      title: "t",
      sourceType: "paste",
      rawText: "Hello. Bye.",
      sentences: SENTENCES,
    });
    expect(await row(id)).toEqual({ status: "complete" });
  });

  it("翻訳中の行を作り、完了にすると、文が入って complete になる", async () => {
    const userId = await createUser();
    const id = await startDoc(userId);
    expect(await row(id)).toEqual({ status: "translating" });

    expect(await documents.completeDocument(userId, id, SENTENCES)).toBe(true);
    expect(await row(id)).toEqual({ status: "complete" });
    expect(await sentenceCount(id)).toBe(2);
  });

  it("文を入れるのに失敗したら、status も translating のまま戻る(まとめて取り消す)", async () => {
    const userId = await createUser();
    const id = await startDoc(userId);
    const duplicated = [SENTENCES[0], { ...SENTENCES[1], position: 0 }];
    await expect(documents.completeDocument(userId, id, duplicated)).rejects.toThrow();
    expect(await row(id)).toEqual({ status: "translating" });
    expect(await sentenceCount(id)).toBe(0);
  });

  it("消された行は完了にできない(false を返し、文も入らない)", async () => {
    const userId = await createUser();
    const id = await startDoc(userId);
    await documents.deleteDocument(userId, id);
    expect(await documents.completeDocument(userId, id, SENTENCES)).toBe(false);
    expect(await row(id)).toBeUndefined();
    expect(await sentenceCount(id)).toBe(0);
  });

  it("完了した行は、もう一度完了にできない(false)", async () => {
    const userId = await createUser();
    const id = await startDoc(userId);
    await documents.completeDocument(userId, id, SENTENCES);
    expect(await documents.completeDocument(userId, id, SENTENCES)).toBe(false);
    expect(await sentenceCount(id)).toBe(2);
  });

  it("訳せなかった行は消せる。完了した行は、同じ関数では消えない", async () => {
    const userId = await createUser();
    const failed = await startDoc(userId);
    await documents.discardTranslatingDocument(userId, failed);
    expect(await row(failed)).toBeUndefined();

    const done = await startDoc(userId);
    await documents.completeDocument(userId, done, SENTENCES);
    await documents.discardTranslatingDocument(userId, done);
    expect(await row(done)).toEqual({ status: "complete" });
  });

  it("翻訳中の行も、本人なら削除(履歴の削除と同じ関数)で消せる。消したあとは完了にできない", async () => {
    const userId = await createUser();
    const id = await startDoc(userId);
    expect(await documents.deleteDocument(userId, id)).toBe(true);
    expect(await row(id)).toBeUndefined();
    expect(await documents.completeDocument(userId, id, SENTENCES)).toBe(false);
  });

  it("他人の翻訳中の行は、完了にも削除にもできず、一覧にも詳細にも出ない", async () => {
    const ownerId = await createUser();
    const otherId = await createUser();
    const id = await startDoc(ownerId);

    expect(await documents.completeDocument(otherId, id, SENTENCES)).toBe(false);
    await documents.discardTranslatingDocument(otherId, id);
    expect(await row(id)).toEqual({ status: "translating" });
    expect(await documents.listDocuments(otherId)).toEqual([]);
    expect(await documents.getDocumentWithSentences(otherId, id)).toBeNull();
  });

  describe("app_user の権限(マイグレーション 0006)", () => {
    it("complete → translating には戻せない(0行)", async () => {
      const userId = await createUser();
      const id = await startDoc(userId);
      await documents.completeDocument(userId, id, SENTENCES);
      const result = await asUser(userId, "update documents set status = 'translating' where id = $1", [id]);
      expect(result.rowCount).toBe(0);
      expect(await row(id)).toEqual({ status: "complete" });
    });

    it("題名など status 以外の列は変えられない(権限エラー)", async () => {
      const userId = await createUser();
      const id = await startDoc(userId);
      await expect(
        asUser(userId, "update documents set title = 'changed' where id = $1", [id])
      ).rejects.toMatchObject({ code: "42501" });
    });

    it("他人の行は、status を変えられない(0行)", async () => {
      const ownerId = await createUser();
      const otherId = await createUser();
      const id = await startDoc(ownerId);
      const result = await asUser(otherId, "update documents set status = 'complete' where id = $1", [id]);
      expect(result.rowCount).toBe(0);
    });
  });

  describe("一覧・詳細の見え方", () => {
    it("6分以内の翻訳中は「翻訳中」として出る。文の数は 0", async () => {
      const userId = await createUser();
      const id = await startDoc(userId);
      expect(await documents.listDocuments(userId)).toEqual([
        expect.objectContaining({ id, status: "translating", sentenceCount: 0 }),
      ]);
      expect(await documents.getDocumentWithSentences(userId, id)).toMatchObject({
        id,
        status: "translating",
        sentences: [],
      });
    });

    it("6分を過ぎた翻訳中は、一覧にも詳細にも出ない。古い完了は出る", async () => {
      const userId = await createUser();
      const stale = await startDoc(userId);
      await ageBy(stale, 7 * 60);
      const done = await startDoc(userId);
      await documents.completeDocument(userId, done, SENTENCES);
      await ageBy(done, 24 * 60 * 60);

      const list = await documents.listDocuments(userId);
      expect(list.map((d) => d.id)).toEqual([done]);
      expect(list[0]).toMatchObject({ status: "complete", sentenceCount: 2 });
      expect(await documents.getDocumentWithSentences(userId, stale)).toBeNull();
      expect(await documents.getDocumentWithSentences(userId, done)).not.toBeNull();
    });
  });

  describe("後片付け(翻訳を始めるとき)", () => {
    it("消えるのは、自分の6分を過ぎた翻訳中だけ", async () => {
      const userId = await createUser();
      const otherId = await createUser();
      const stale = await startDoc(userId);
      await ageBy(stale, 7 * 60);
      const fresh = await startDoc(userId);
      const oldDone = await startDoc(userId);
      await documents.completeDocument(userId, oldDone, SENTENCES);
      await ageBy(oldDone, 7 * 60);
      const othersStale = await startDoc(otherId);
      await ageBy(othersStale, 7 * 60);

      const next = await startDoc(userId);

      expect(await row(stale)).toBeUndefined();
      expect(await row(fresh)).toEqual({ status: "translating" });
      expect(await row(oldDone)).toEqual({ status: "complete" });
      expect(await row(othersStale)).toEqual({ status: "translating" });
      expect(await row(next)).toEqual({ status: "translating" });
    });
  });
});

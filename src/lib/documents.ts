// 文書(documents)と文(sentences)の保存・一覧・取得・削除を、ユーザーごとに行う。
// すべて1つのトランザクション内で app.user_id を設定し、行レベルセキュリティを効かせる。
//
// 翻訳中の文書: 翻訳を始めたときに status = 'translating' の行を作り、全部訳せたら文を入れて
// 'complete' にする。訳せなければ行ごと消す。サーバーが落ちて translating のまま残った行は、
// 始めてから STALE_TRANSLATING_SECONDS を過ぎたら、一覧にも詳細にも出さない(時刻は DB の now() で比べる)。

import type { PoolClient } from "@neondatabase/serverless";
import { getPool } from "./db";
import { consumeTicketForSave } from "./translation-ticket";

export interface SaveDocumentSentence {
  position: number;
  original: string;
  translation: string;
}

export type DocumentStatus = "translating" | "complete";

// 翻訳中の行を「サーバーが落ちて残ったもの」とみなすまでの秒数。
// 翻訳の関数は最長300秒(maxDuration)で必ず止まるので、それより長くとる
export const STALE_TRANSLATING_SECONDS = 360;

// 一覧・詳細に出す行の条件(d は documents の別名、$2 は STALE_TRANSLATING_SECONDS)
const VISIBLE_DOCUMENT = `(d.status = 'complete' or d.created_at > now() - make_interval(secs => $2))`;

// 引数: ユーザーID、そのユーザーとして行う処理 / 返り値: 処理の返り値(例外なら ROLLBACK して投げ直す)
async function inUserTransaction<T>(userId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("select set_config('app.user_id', $1, true)", [userId]);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export interface SaveDocumentInput {
  userId: string;
  title: string;
  sourceType: "pdf" | "txt" | "paste";
  rawText: string;
  sentences: SaveDocumentSentence[];
}

// 引数: 開始済みのトランザクション、保存する文書の内容 / 返り値: 作成した文書のID
async function insertDocument(client: PoolClient, input: SaveDocumentInput): Promise<number> {
  await client.query("select set_config('app.user_id', $1, true)", [input.userId]);
  const result = await client.query<{ document_id: number }>(
    `with new_document as (
       insert into documents (user_id, title, source_type, raw_text)
       values ($1, $2, $3, $4)
       returning id
     )
     insert into sentences (document_id, user_id, position, original, translation)
     select nd.id, $1, s.position, s.original, s.translation
     from new_document nd,
          jsonb_to_recordset($5::jsonb) as s(position int, original text, translation text)
     returning document_id`,
    [input.userId, input.title, input.sourceType, input.rawText, JSON.stringify(input.sentences)]
  );
  return result.rows[0].document_id;
}

// 引数: 保存する文書の内容(ユーザーID・題名・原文・文の配列) / 返り値: 作成した文書のID
export async function saveDocument(input: SaveDocumentInput): Promise<number> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const id = await insertDocument(client, input);
    await client.query("COMMIT");
    return id;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// 引数: 翻訳チケット、保存する文書の内容(ユーザーID以外) / 返り値: 作成した文書のID(チケットが使えなければ null)
export async function saveDocumentWithTicket(
  ticket: string,
  input: Omit<SaveDocumentInput, "userId">
): Promise<number | null> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const userId = await consumeTicketForSave(client, ticket, input.rawText);
    if (!userId) {
      await client.query("ROLLBACK");
      return null;
    }
    const id = await insertDocument(client, { ...input, userId });
    await client.query("COMMIT");
    return id;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export type TranslatingDocumentInput = Omit<SaveDocumentInput, "sentences">;

// 引数: ユーザーID / 返り値: なし(その人の、STALE_TRANSLATING_SECONDS を過ぎた翻訳中の行を消す)
// 同時に動いている別の翻訳の行を消さないよう、時間を過ぎたものだけを消す
async function pruneStaleTranslating(userId: string): Promise<void> {
  await inUserTransaction(userId, (client) =>
    client.query(
      `delete from documents
        where user_id = $1 and status = 'translating'
          and created_at <= now() - make_interval(secs => $2)`,
      [userId, STALE_TRANSLATING_SECONDS]
    )
  );
}

// 引数: ユーザーID・題名・入力の種類・原文 / 返り値: 作った翻訳中の文書のID
export async function createTranslatingDocument(input: TranslatingDocumentInput): Promise<number> {
  try {
    await pruneStaleTranslating(input.userId);
  } catch (error) {
    // 見えない行の後片付けなので、失敗しても翻訳は止めない
    console.error("Failed to prune stale translating documents:", error);
  }
  return inUserTransaction(input.userId, async (client) => {
    const result = await client.query<{ id: number }>(
      `insert into documents (user_id, title, source_type, raw_text, status)
       values ($1, $2, $3, $4, 'translating')
       returning id`,
      [input.userId, input.title, input.sourceType, input.rawText]
    );
    return result.rows[0].id;
  });
}

// 引数: ユーザーID、翻訳中の文書のID、文の配列 / 返り値: 完了にできたか(行が消されていたら false)
// status を先に complete にして行を押さえ、そのあと文を入れる。どちらかが失敗したら両方とも取り消す
export async function completeDocument(
  userId: string,
  documentId: number,
  sentences: SaveDocumentSentence[]
): Promise<boolean> {
  return inUserTransaction(userId, async (client) => {
    const updated = await client.query(
      `update documents set status = 'complete'
        where id = $1 and user_id = $2 and status = 'translating'
        returning id`,
      [documentId, userId]
    );
    if (updated.rowCount === 0) return false;
    await client.query(
      `insert into sentences (document_id, user_id, position, original, translation)
       select $1, $2, s.position, s.original, s.translation
       from jsonb_to_recordset($3::jsonb) as s(position int, original text, translation text)`,
      [documentId, userId, JSON.stringify(sentences)]
    );
    return true;
  });
}

// 引数: ユーザーID、翻訳中の文書のID / 返り値: なし(訳せなかった翻訳の行を消す。完了した行は消さない)
export async function discardTranslatingDocument(userId: string, documentId: number): Promise<void> {
  await inUserTransaction(userId, (client) =>
    client.query(`delete from documents where id = $1 and user_id = $2 and status = 'translating'`, [
      documentId,
      userId,
    ])
  );
}

export interface DocumentSummary {
  id: number;
  title: string;
  sourceType: "pdf" | "txt" | "paste";
  createdAt: string;
  sentenceCount: number;
  status: DocumentStatus;
}

// 引数: ユーザーID / 返り値: 文書の一覧(新しい順、文の件数つき)
export async function listDocuments(userId: string): Promise<DocumentSummary[]> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("select set_config('app.user_id', $1, true)", [userId]);

    const result = await client.query<{
      id: number;
      title: string;
      source_type: "pdf" | "txt" | "paste";
      created_at: string;
      sentence_count: number;
      status: DocumentStatus;
    }>(
      `select d.id, d.title, d.source_type, d.created_at, d.status, count(s.id)::int as sentence_count
       from documents d
       left join sentences s on s.document_id = d.id
       where d.user_id = $1 and ${VISIBLE_DOCUMENT}
       group by d.id
       order by d.created_at desc`,
      [userId, STALE_TRANSLATING_SECONDS]
    );

    await client.query("COMMIT");
    return result.rows.map((row) => ({
      id: row.id,
      title: row.title,
      sourceType: row.source_type,
      createdAt: row.created_at,
      sentenceCount: row.sentence_count,
      status: row.status,
    }));
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export interface DocumentDetail {
  id: number;
  title: string;
  sourceType: "pdf" | "txt" | "paste";
  createdAt: string;
  status: DocumentStatus;
  sentences: { id: number; original: string; translation: string }[];
}

// 引数: ユーザーID、文書ID / 返り値: 文書と文の一覧(見つからなければ null)
export async function getDocumentWithSentences(
  userId: string,
  documentId: number
): Promise<DocumentDetail | null> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("select set_config('app.user_id', $1, true)", [userId]);

    const docResult = await client.query<{
      id: number;
      title: string;
      source_type: "pdf" | "txt" | "paste";
      created_at: string;
      status: DocumentStatus;
    }>(
      `select d.id, d.title, d.source_type, d.created_at, d.status from documents d
       where d.id = $1 and ${VISIBLE_DOCUMENT} and d.user_id = $3`,
      [documentId, STALE_TRANSLATING_SECONDS, userId]
    );
    if (docResult.rows.length === 0) {
      await client.query("COMMIT");
      return null;
    }

    const sentencesResult = await client.query<{
      id: number;
      original: string;
      translation: string;
    }>(
      `select id, original, translation from sentences
       where document_id = $1 and user_id = $2
       order by position asc`,
      [documentId, userId]
    );

    await client.query("COMMIT");
    const doc = docResult.rows[0];
    return {
      id: doc.id,
      title: doc.title,
      sourceType: doc.source_type,
      createdAt: doc.created_at,
      status: doc.status,
      sentences: sentencesResult.rows,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// 引数: ユーザーID、文書ID / 返り値: 削除できたかの真偽値
export async function deleteDocument(userId: string, documentId: number): Promise<boolean> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("select set_config('app.user_id', $1, true)", [userId]);

    const result = await client.query(`delete from documents where id = $1 and user_id = $2`, [
      documentId,
      userId,
    ]);

    await client.query("COMMIT");
    return (result.rowCount ?? 0) > 0;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

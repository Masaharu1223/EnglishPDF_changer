-- 履歴の文書に状態(翻訳中・完了)を持たせる。
-- 翻訳を始めたときに translating の行を作り、全部訳せたら complete にする。訳せなければ行ごと消す。
-- 今ある行は、すべて最後まで訳せたものなので complete になる。
--
-- scripts/migrate.mjs は全部のファイルを流し直すので使わない。このファイルだけを psql で流す:
--   psql "$URL" -v ON_ERROR_STOP=1 -f db/migrations/0006_documents_status.sql
-- 本番では、アプリのデプロイより先に流す(古いコードは default の complete で、そのまま動く)。

begin;
-- 長いトランザクションが残っていたら、待ち続けてアプリを止めないよう、5秒であきらめる
set local lock_timeout = '5s';

alter table documents
  add column status text not null default 'complete'
    constraint documents_status_check check (status in ('translating', 'complete'));

-- アプリが変えてよいのは status の列だけ(題名や原文は、今までどおり変えられない)
grant update (status) on documents to app_user;

-- 自分の translating の行を complete にすることだけを許す
create policy "documents_complete_own" on documents for update to app_user
  using      (user_id = nullif(current_setting('app.user_id', true), '') and status = 'translating')
  with check (user_id = nullif(current_setting('app.user_id', true), '') and status = 'complete');

commit;

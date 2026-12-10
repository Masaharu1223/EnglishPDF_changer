-- 翻訳チケット(#54、0005)の表を消す。
-- 画面は /api/translations を1回呼ぶ形になり(PR 3)、チケットを発行・使う API は PR 5 で消したため。
-- 表に入っているのは、24時間で期限が切れる使い捨ての値(ハッシュ)だけ。
--
-- scripts/migrate.mjs は全部のファイルを流し直すので使わない。このファイルだけを psql で流す:
--   psql "$URL" -v ON_ERROR_STOP=1 -f db/migrations/0007_drop_translation_tickets.sql
-- 本番では、アプリのデプロイ(表を使わなくなる)のあとに流す。先に消すと、古いコードが動いている間に
-- チケットの API が呼ばれたとき 500 になるため。
-- 流したあとは、PR 5 より前のコード(表を使う)には戻せない。戻すなら 0005 で表を作り直す(中身は使い捨てなので、空でよい)。

begin;
-- 長いトランザクションが残っていたら、待ち続けてアプリを止めないよう、5秒であきらめる
set local lock_timeout = '5s';

-- 索引と app_user への権限は、表と一緒に消える
drop table if exists translation_tickets;

commit;

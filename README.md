# PDF Exchange English

![Next.js](https://img.shields.io/badge/next.js-000000?style=for-the-badge&logo=nextdotjs&logoColor=white)
![React](https://img.shields.io/badge/-ReactJs-61DAFB?logo=react&logoColor=white&style=for-the-badge)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/tailwindcss-%2338B2AC.svg?style=for-the-badge&logo=tailwind-css&logoColor=white)
![Claude](https://img.shields.io/badge/Claude%20API-D97757?style=for-the-badge&logo=anthropic&logoColor=white)
![Neon](https://img.shields.io/badge/Neon-00E599?style=for-the-badge&logo=postgresql&logoColor=white)
![Better Auth](https://img.shields.io/badge/Better%20Auth-000000?style=for-the-badge)
![ElevenLabs](https://img.shields.io/badge/ElevenLabs-000000?style=for-the-badge)
![Vercel](https://img.shields.io/badge/Vercel-000000?style=for-the-badge&logo=vercel&logoColor=white)

## プロジェクト概要

PDF / テキストファイルから英文を抽出し、日本語訳付きの学習カード・シャドーイング用テキストにする Next.js アプリ。翻訳は Claude API、音声読み上げは ElevenLabs が担う。

Google ログインすると、処理結果(抽出した文とその翻訳)が Neon(Postgres)に自動保存される。未ログインでも抽出・翻訳・音声再生自体はそのまま利用できる。

## 使用技術一覧

| 種別 | 技術 |
|---|---|
| フレームワーク | Next.js 16 (App Router), React 19, TypeScript |
| スタイリング | Tailwind CSS |
| 翻訳 | Claude API(`@anthropic-ai/sdk`、Tool Use。既定モデル `claude-haiku-4-5-20251001`） |
| 認証 | Better Auth(Google OAuthのみ） |
| DB | Neon（サーバーレスPostgres。`@neondatabase/serverless`経由、ORM不使用） |
| 音声合成 | ElevenLabs API |
| PDF / OCR | pdf-parse、tesseract.js（テキストが取れない PDF への OCR フォールバック） |
| PDF出力 | html2canvas、jsPDF（抽出結果・シャドーイング用テキストのPDFダウンロード） |
| デプロイ先 | Vercel |

## 必要な環境変数

> 利用料金と利用制限の考え方(非エンジニア向け)は [docs/api-cost.md](docs/api-cost.md) を参照してください。

`.env.example` を `.env.local` にコピーして設定する。

| 変数 | 用途 |
|---|---|
| `ANTHROPIC_FEDERATION_RULE_ID` | 翻訳(Claude API)の認証に使うルールの ID(`fdrl_` で始まる)。API キーは使わない(後述「Claude の認証」) |
| `ANTHROPIC_ORGANIZATION_ID` | Anthropic の組織の ID |
| `ANTHROPIC_SERVICE_ACCOUNT_ID` | このアプリ用のサービスアカウントの ID(`svac_` で始まる)。ルールが1つのサービスアカウントだけを対象にしていれば、なくても動く |
| `ANTHROPIC_MODEL` | （任意）翻訳モデルの上書き。既定 `claude-haiku-4-5-20251001` |
| `ELEVENLABS_API_KEY` | 音声合成(ElevenLabs)用キー |
| `ELEVENLABS_VOICE_ID` | （任意）ElevenLabsのボイスID。未設定時はコード内既定値を使用 |
| `DATABASE_URL` / `DATABASE_URL_UNPOOLED` | Neonの**所有者ロール**の接続文字列。`scripts/migrate.mjs`によるマイグレーション専用で、アプリの実行時コードからは使わない |
| `DATABASE_URL_APP` | アプリが実際に使う、権限を絞った`app_user`ロールの接続文字列。手動で取得するのではなく`scripts/migrate.mjs`の初回実行時に自動生成・書き込みされる(後述) |
| `BETTER_AUTH_SECRET` | Better Authのセッション暗号化用シークレット。`openssl rand -base64 32`で生成 |
| `BETTER_AUTH_URL` | アプリのURL(開発時は`http://localhost:3000`) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuthログイン用 |
| `USAGE_LIMIT_ANON_IP_CHARS` | （任意）未ログインの同一IPが1日に翻訳できる文字数。既定 `12000` |
| `USAGE_LIMIT_ANON_TOTAL_CHARS` | （任意）未ログイン全体の1日の合計上限。既定 `48000` |
| `USAGE_LIMIT_USER_CHARS` | （任意）ログイン済みユーザー1人の1日の上限。既定 `30000` |
| `USAGE_LIMIT_OTHERS_TOTAL_CHARS` | （任意）自分以外の全ユーザー(未ログイン+ログイン済み)の1日の合計上限。費用の天井。既定 `100000` |
| `USAGE_LIMIT_OWNER_CHARS` | （任意）許可リストのアカウントの1日の上限(安全装置)。既定 `100000` |
| `USAGE_MIN_CHARGE_CHARS` | （任意）翻訳1リクエストの最低課金(文字数換算)。短いテキストでも、Claude の呼び出しには固定のコストがかかるため、この文字数分は枠から減る。既定 `500`。出力の上限(`max_tokens`)は、チャンクの長さに合わせて絞っている |
| `USAGE_LOCK_TIMEOUT_MS` | （任意）使用量の記録で、他のリクエストのロックを待つ最大時間(ミリ秒)。既定 `5000`。超えたら「混み合っています」(429、`reason: busy`)として断る |
| `FEATURE_ALLOWED_EMAILS` | （任意）試験導入の機能を使えるメールアドレス(カンマ区切り)。許可リストのアカウントは、上の全体上限に数えない(**自分以外のアカウントを入れると、そのアカウントの費用は月5,000円の枠に数えられない**ので、自分のアカウントだけにする)。未設定なら誰にも許可しない |

上限は1日(UTC。日本時間の毎日9:00にリセット)あたりの文字数で、`usage`テーブルに記録する。環境変数を変更したときは、Vercelで保存したあとRedeployしないと反映されない。

### Vercel での `DATABASE_URL` / `DATABASE_URL_UNPOOLED` の置き場所

Vercel では、この2つを **Production だけ** に置く(Preview・Development には置かない)。

- この2つは本番 DB の所有者ロールの接続文字列で、表を消す、行レベルセキュリティ(RLS)を無視して全員のデータを読み書きする、といった何でもできる強い権限を持つ。
- Preview のデプロイは、ブランチを push するたびに作られ、作業中のコードや、そのブランチで入れた依存パッケージが動く。そこに所有者の接続文字列を渡すと、コードの誤りで本番 DB を壊したり、悪意のあるパッケージに接続文字列を読まれて外に送られたりするおそれがある。
- アプリの実行時コードは、どちらも読まない(読むのは権限を絞った `DATABASE_URL_APP` だけ)。そのため本来は Production にも要らないが、Neon との連携で入った変数の場合、消すと連携の動きに影響することがあるので、少なくとも Production だけに絞っている。
- 必要な場所に、必要な分だけ権限を渡す(最小権限)という考え方による。

### Claude の認証(OIDC フェデレーション)

翻訳で Claude を呼ぶときは、API キーを使わない。Vercel が関数に渡す ID トークン(JWT)を、Claude の Workload Identity Federation で、短い時間だけ使えるアクセストークンに交換して使う。交換、トークンの保持、切れる前の取り直しは SDK(`@anthropic-ai/sdk`)がやる。

- 期限のない秘密の値を、Vercel にも `.env.local` にも置かずに済む。漏れても、被害はトークンの期限までで終わる。
- 環境変数に置くのは、ルール・組織・サービスアカウントの ID だけで、どれも秘密ではない。

最初に1回だけ、Claude Console の Settings → Workload identity で次を作る(組織の管理者の権限が要る)。

1. 発行元(Custom OIDC): Vercel のプロジェクト設定にある OIDC の発行元の URL(トークンの `iss` と同じ値)。JWKS は OIDC ディスカバリーのまま。「トークンの検証」は次のようにする
   - JTI リプレイ保護: オフ。Vercel のトークンには `jti` がなく、同じトークンを何度も交換に使うため
   - トークンの最大有効期間: 12 時間。手元で `vercel link` が取ってくる開発用のトークンが12時間あるため(1 のままだと `jwt_lifetime_too_long` で断られる)
2. サービスアカウント: このアプリ用
3. ルール: `sub` が `owner:<チーム>:project:english-pdf-changer:environment:production` と `…:environment:development` のトークンだけを通す。条件は CEL 式で `claims.sub in [...]` と書く。アクセストークンの有効期間は短めにする。対象は、上のサービスアカウント1つと、ワークスペース1つに絞る(アプリはワークスペースの ID を渡さないため、複数を対象にすると交換が失敗する)

作った ID は、Vercel の Production と Development に置く(Preview には置かない。Preview には DB の接続先もなく、ルールでも通さない)。

手元で動かすときは、Vercel CLI で `vercel login` と `vercel link` をしておく。`@vercel/oidc` が、そのログイン情報から開発用の ID トークンを取ってくる(約12時間で切れたら、自動で取り直す)。`vercel env pull` は `.env.local` を丸ごと上書きするので使わない。

`vercel link` について、手元で確かめて分かったことが2つある。

- `.vercel/project.json` ができていることを確かめる。`.vercel/repo.json` だけだと、トークンが切れたときに取り直せない(`project.json not found` のエラーになる)。そのときは `repo.json` をどけて、`vercel link --yes --scope <チーム> --project english-pdf-changer` でリンクし直す
- `vercel link` は `.gitignore` に `.env*` を書き足すことがある。もともと `.env*.local` と `.vercel` は除外してあるので、`git checkout -- .gitignore` で戻す(`.env*` のままだと `.env.example` まで除外の対象になる)

## 主要コマンド

| コマンド | 内容 |
|---|---|
| `npm install` | 依存パッケージのインストール |
| `npm run dev` | 開発サーバー起動（http://localhost:3000） |
| `npm run build` | 本番ビルド |
| `npm run start` | 本番サーバー起動 |
| `npm run lint` | ESLint 9(flat config)実行 |
| `node --env-file=.env.local scripts/migrate.mjs` | DBマイグレーション実行(初回セットアップ時のみ。後述) |

## ディレクトリ構成

```
.
├── db/
│   └── migrations/           # DBマイグレーションSQL(番号順に適用)
├── scripts/
│   └── migrate.mjs           # db/migrations/ を順に実行するセットアップ用スクリプト
├── src/
│   ├── app/
│   │   ├── api/
│   │   │   ├── auth/[...all]/  # Better Authハンドラ
│   │   │   ├── documents/[id]/ # 履歴の教材の削除API
│   │   │   ├── translations/   # 本文の取り出し(OCRフォールバック含む)・分割・翻訳(Claude API)・履歴への保存を1回で行うAPI(NDJSONで進み具合を返す)
│   │   │   ├── tts/            # ElevenLabs音声合成
│   │   │   └── usage/          # 今日の残りの翻訳文字数
│   │   ├── history/           # 履歴の一覧・詳細
│   │   ├── page.tsx           # トップページ(アップロード〜結果表示)
│   │   └── layout.tsx
│   ├── components/            # UIコンポーネント(Header, AuthButton, SentenceCard等)
│   ├── lib/                   # llm.ts(Claude API), auth.ts, db.ts, documents.ts, elevenlabs.ts等
│   └── types/                 # 共有型定義
└── .env.example
```

## 開発環境の構築手順

### 前提条件

- Node.js 24.x(`.nvmrc` と `package.json` の `engines` で固定。手元は `nvm use`、CI は `.nvmrc`、本番の Vercel は `engines` を読む。`package-lock.json` を使用。npm 想定。`scripts/migrate.mjs` が Node 標準の `--env-file` を使う)
- Neonプロジェクト(DB用)
- Google CloudのOAuthクライアント(Googleログイン用)
- Anthropic の Workload identity の設定(上記「Claude の認証」)と、Vercel CLI(`npm i -g vercel`)
- ElevenLabsのAPIキー

### 1. リポジトリをクローンし依存パッケージをインストール

```bash
git clone git@github.com:Masaharu1223/EnglishPDF_changer.git
cd EnglishPDF_changer
npm install
```

### 2. Neonプロジェクトを作成

[neon.com](https://neon.com) でプロジェクトを作成し、`DATABASE_URL`・`DATABASE_URL_UNPOOLED`(所有者ロールの接続文字列)を取得する。

> Vercel経由でNeonを使っている別プロジェクトが既にある場合、Neonのコンソールから直接新規プロジェクトを作成しようとすると `organization is managed by Vercel` というエラーになることがある。その場合はVercelダッシュボードの **Storage → Create Storage** から作成する(後述トラブルシューティング参照)。

### 3. Google OAuthクライアントを作成

Google Cloud Consoleで「Google Auth Platform」→「クライアント」から、アプリケーションの種類 **Web application** でOAuthクライアントを作成する。

- 承認済みのJavaScript生成元: `http://localhost:3000`
- 承認済みのリダイレクトURI: `http://localhost:3000/api/auth/callback/google`

### 4. 環境変数を設定

```bash
cp .env.example .env.local
```

`.env.local` を編集し、上記「必要な環境変数」のうち `DATABASE_URL_APP` 以外(`ANTHROPIC_FEDERATION_RULE_ID`・`ANTHROPIC_ORGANIZATION_ID`・`ANTHROPIC_SERVICE_ACCOUNT_ID`・`ELEVENLABS_API_KEY`・`DATABASE_URL`・`DATABASE_URL_UNPOOLED`・`GOOGLE_CLIENT_ID`・`GOOGLE_CLIENT_SECRET`)を入力する。`BETTER_AUTH_SECRET` は `openssl rand -base64 32` で生成した値を、`BETTER_AUTH_URL` には `http://localhost:3000` を設定する。`DATABASE_URL_APP` は空のままでよい(次のステップで自動生成される)。

あわせて、Claude の認証のために、リポジトリのフォルダで次を実行する(`.vercel/` ができる。Git には入らない)。

```bash
vercel login
vercel link
```

### 5. DBマイグレーションを実行

```bash
node --env-file=.env.local scripts/migrate.mjs
```

`db/migrations/` 配下のSQLを順に実行し、認証用テーブル・`documents`/`sentences`テーブル・RLSを設定したうえで、権限を絞った `app_user` ロールを作成する。生成したパスワードを含む接続文字列は **画面には出力されず**、`.env.local` の `DATABASE_URL_APP` に自動で書き込まれる。

> このスクリプトは冪等ではない。同じDBに対して2回実行すると `CREATE TABLE` 等で失敗する。

### 6. 開発サーバーを起動

```bash
npm run dev
```

[http://localhost:3000](http://localhost:3000) を開く。

## 既知の制限・TODO

- 翻訳API(`/api/translations`)には、1日あたりの文字数の上限がある(未ログイン・ログイン済みで別枠。上限値と環境変数は上の表を参照)。一度に翻訳できるのは30,000字まで。翻訳の途中で一部のチャンクが失敗したときは、翻訳できた分を表示するが、抜けがあるため履歴には保存しない。音声合成(`/api/tts`)はログイン必須で、許可リストのアカウントだけが使える(試験導入。使用量の記録はまだなく、1回の本文は5,000文字まで)
- ログイン中のユーザーが保存できる件数に上限がない(Neon無料枠の保護のため将来的に必要)

## トラブルシューティング

### Neonで新規プロジェクトを作ろうとすると `organization is managed by Vercel` と出る

そのNeonアカウントが、別プロジェクトで既にVercel経由のNeon連携を使っている場合に起きる。Neonのコンソールからではなく、**Vercelダッシュボード → 対象プロジェクト → Storage → Create Storage** から作成する。

### 本番で `[BetterAuthError]: You are using the default secret. Please set 'BETTER_AUTH_SECRET'` が出る

Vercelの環境変数に `BETTER_AUTH_SECRET` が設定されていないか、設定後に**再デプロイしていない**ことが原因。Vercelは環境変数を保存した時点ではなく、デプロイ(ビルド)した時点で読み込むため、設定後は必ずRedeployが必要。

### 本番でGoogleログインを押しても何も起きない

`https://<プロジェクト名>-<ハッシュ>-<チーム名>.vercel.app` のような、デプロイごとに変わる個別URLからアクセスしている可能性がある。`BETTER_AUTH_URL` に設定した安定ドメイン(例: `https://english-pdf-changer.vercel.app`)からアクセスし直す。

### `scripts/migrate.mjs` が2回目の実行で失敗する

想定通りの挙動(上記「開発環境の構築手順」参照)。スクリプトは冪等ではないため、スキーマを作り直したい場合はNeon側でテーブル・ロールを手動で削除してから再実行する。

### 翻訳実行時にエラーが返る

サーバーのログに出ているエラーで見分ける。

- `ANTHROPIC_FEDERATION_RULE_ID is not set` など: その環境変数が未設定。Vercel では、変えたあとに Redeploy が要る。
- `Token exchange failed with status 401`: Claude Console の設定に合わない(発行元の URL、`sub` の条件、トークンの最大有効期間など)。理由は Claude Console の Workload identity の「認証イベント」に出る(例: `jwt_lifetime_too_long` なら、発行元の最大有効期間を見直す)。
- `The 'x-vercel-oidc-token' header is missing` や `project.json not found` など、Vercel のトークンを取れないというエラー(手元): `vercel login` と `vercel link` をし直す。`.vercel/project.json` ができているかも確かめる(上記「Claude の認証」)。

### ログイン後にリダイレクトエラーになる

Google Cloud Console側の承認済みリダイレクトURIが、`BETTER_AUTH_URL`(例: `http://localhost:3000`)+`/api/auth/callback/google` と完全に一致しているか確認する。

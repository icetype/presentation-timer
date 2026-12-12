# Cloudflareで自分用の同期リレーを使う

日本語 · [English](cloudflare.en.md) · [README](../README.md)

会場Wi-Fiで端末同士が直接つながらないときは、中継サーバーを経由して同期できます。

**中継URLを渡された方**は、[演台と時計係の端末をつなぐ手順](#connect)から始めてください。**中継サーバーを用意する方**は、手順1から順に進めます。Cloudflare WorkersとD1でサーバーを用意し、会場のWi-FiからそのURLをHTTPSで開けることを確認します。

無料アカウントと付属の `workers.dev` URLで始められます。利用できる量は、後述の[無料枠と日常の運用](#無料枠と日常の運用)を確認してください。

## 1. 準備する

1. [Cloudflareのアカウント](https://dash.cloudflare.com/sign-up)を作成します。Workers Freeで進めてください。無料での開始にクレジットカードは不要です。アカウントの2段階認証も有効にします。
2. [Node.js](https://nodejs.org/)の現在サポート中のLTS版をインストールします。このプロジェクトの最低要件は22.13以降です。
3. 最新のプロジェクト一式をダウンロード・展開し、**`package.json` があるフォルダー**でターミナルを開きます。`dist` フォルダー内ではありません。
4. 次を実行します。

```sh
npm ci
npx wrangler login
```

ログイン用のブラウザーが開いたら、使用するCloudflareアカウントで認証します。以下のコマンドも、同じプロジェクトのフォルダーで実行してください。

## 2. 保存先のD1データベースを作る

初回だけ実行します。

```sh
npx wrangler d1 create presentation-timer --no-update-config
```

出力に表示される **`database_id`** を控えます。次の手順で使います。

同名のデータベースを作成済みなら削除せず、次でIDを確認して再利用してください。

```sh
npx wrangler d1 list
```

## 3. 設定ファイルを用意する

ファイルマネージャーで **`wrangler.example.jsonc` を複製し、`wrangler.jsonc` に名前を変えます。** すでに設定済みの `wrangler.jsonc` がある場合は、そのファイルを使い続けてください。

`wrangler.jsonc` をテキストエディターで開き、`REPLACE_WITH_YOUR_D1_DATABASE_ID` を、先ほどのIDに置き換えて保存します。

公開版のアプリを使う場合は、ほかの設定はそのままで使えます。

自分のGitHub Pagesからも使う場合は、`ALLOWED_ORIGINS` にそのオリジンを追加します。複数はカンマで区切ります。例えば `https://icetype.github.io,https://YOUR-ACCOUNT.github.io` です。**`/presentation-timer/` などのパスや末尾の `/` は含めません。** Cloudflare側のアプリからの同一オリジン接続は、自動で許可されます。

CloudflareのAPIトークンやパスワードを、プロジェクトのファイルに書き込んだりGitHubに公開したりしないでください。

## 4. ビルドして確認する

```sh
npm run check
npm test
npm run build
npm run validate:artifact -- --worker
npx wrangler deploy --dry-run
```

すべてエラーなく終わったら次へ進みます。この段階ではまだ公開されません。

## 5. データベースを準備し、公開する

```sh
npx wrangler d1 migrations apply DB --remote
npx wrangler deploy
```

マイグレーションの確認が出たら、対象が先ほど作成したデータベースであることを確認して進めます。**`--remote` を付けてください。** 省略すると手元の開発用データベースだけに適用されます。

完了時に表示される **`https://presentation-timer.<自分のサブドメイン>.workers.dev`** の形式のURLを控えます。サブドメインの設定を求められた場合は、画面の案内に従って設定してください。

ブラウザーで、そのURLの末尾に **`/api/health`** を付けて開き、`"ok": true` が含まれる応答を確認します。続けて、次の手順で2台を接続します。

<a id="connect"></a>

## 6. GitHub Pagesの画面から接続する

1. **演台の端末**で [Presentation Timerの公開版](https://icetype.github.io/presentation-timer/) または自分のGitHub Pages版を開きます。
2. 演台で **Connect → Server** にWorkerのHTTPS URLを入力し、**Presenter** を選んでQRを表示します。URLに `/api` や `/api/health` は付けません。
3. **時計係の端末**で演台のQRを読むか、演台の **Copy link** で送った招待リンクを開きます。中継URLはQRと招待リンクに含まれます。
4. 時計係の端末で **Start → Pause → Resume** を試し、演台の時間表示が追従することを確かめます。確認後は **Reset** を押し、最初の発表に備えます。

すでに接続中の場合は、発表の合間にTimekeeperで **End session**、Presenterで **Leave** を押してから設定します。時計係を先に準備する場合は、その端末にWorkerのURLを入力して **Timekeeper** を選び、演台でQRを読みます。

iPhoneのQRコードリーダーでタイマーが開かないときは、同じ招待リンクをSafariで開いてください。

### 6桁コードで接続する場合

初回接続・時計係の交代・再接続とも、コードを入力する端末で **Connect → Server** に同じ中継URLを入力してから、**Join with a code** に6桁コードを入れて **Join** を押します。

### Cloudflare側のアプリを開く方法

両端末で、発行されたWorkerのHTTPS URL自体を開いて使うこともできます。この場合は **Server欄を空欄**にして、演台で **Connect → Presenter** を選び、時計係の端末でQRを読みます。同じ場所にある中継が自動で選ばれます。

自分のGitHub Pagesを会場用に固定する場合は、`dist/index.html` の `presentation-timer-relay` メタタグの `content` に、そのWorkerのHTTPS URLを設定します。初めて開く両端末で同じ中継先が選ばれます。Timekeeperがブラウザーに保存したサーバー設定は、この既定値より優先されます。

## 無料枠と日常の運用

開始・一時停止・リセットなどがPresenterへ反映されるまで、通常は最大約2秒と通信時間がかかります。**時間の進行は共通の基準時刻に同期しており、更新を待っている間も表示は進みます。**

約2秒ごとに状態を取得するため、**2台を8時間接続すると、定期的な取得は約28,800回**が目安です。接続・操作・ページ表示などの通信も別途加わります。Pause中や開始前も、接続を維持していれば取得は続きます。共有を終えたら **End session** を押してください。同じ接続で次の発表へ進む場合は **Reset** を使います。

2026年12月7日確認時点で、[Workers Freeの上限](https://developers.cloudflare.com/workers/platform/limits/)は**アカウント全体で1日100,000リクエスト**です。日本時間の午前9時にリセットされます。同じリレーを使う別会場や、同アカウントの他のWorkersの利用も合算されます。無料プランの上限に達すると同期要求がエラーになります。Cloudflareの管理画面で利用量を確認してください。

[D1の無料枠](https://developers.cloudflare.com/d1/platform/pricing/)はアカウント全体で1日500万行の読み取り、10万行の書き込みです。[容量上限](https://developers.cloudflare.com/d1/platform/limits/)は1データベース500 MB、アカウント全体で5 GBです。

### 保存とアクセスの範囲

- タイマーの設定名と進行状態はCloudflareに保存されます。セッションは作成から24時間で期限切れになります。期限切れのデータは自動で削除されます。
- 表示用の6桁コードやリンクは、タイマーの閲覧用です。時計係の招待・交代・再接続用のQRコードやリンクは、時計係として接続するためのものです。
- リレーには利用者のログイン制限がありません。`ALLOWED_ORIGINS` を設定しても、第三者による利用や大量アクセスを完全には防げず、無料枠を消費される可能性があります。不特定多数へ共用する場合は、利用者を制限するなどの追加対策を検討してください。

この構成は小規模な個人用の中継を無料で運用するためのものです。会場からCloudflareへ接続できること、端末をスリープさせずに同期が続くことを、本番前に確認してください。

## 更新するとき

経過時間の修正と交代前後の台数比較を中継方式で使うには、画面と中継サーバーの両方をこの版に更新してください。D1のスキーマ変更はありません。

**`wrangler.jsonc` とD1データベースはそのまま使います。** データベースの再作成や設定ファイルの複製を繰り返す必要はありません。新しいソースに更新したら、次を実行します。

```sh
npm ci
npm run check
npm test
npm run build
npm run validate:artifact -- --worker
npx wrangler deploy --dry-run
npx wrangler d1 migrations apply DB --remote
npx wrangler deploy
```

自分のGitHub Pagesでも公開している場合は、そのリポジトリにも最新の `dist` ファイルをアップロードします。発表の合間に両端末で再読み込みしてください。接続元の追加など、設定を変更するときは `wrangler.jsonc` を編集して再デプロイします。管理画面だけで変更すると、次のデプロイでローカルの設定に戻る場合があります。

## 困ったとき

| 症状 | 確認すること |
| --- | --- |
| `database already exists` | `npx wrangler d1 list` で既存IDを確認して使います。 |
| `/api/health` が503になる | `binding` が `DB` か、正しい `database_id` か、`migrations apply DB --remote` を実行したか確認します。 |
| GitHub Pagesから接続先を拒否される | `ALLOWED_ORIGINS` に、アプリのオリジン（公開版は `https://icetype.github.io`）が含まれるか確認します。余分なパスや末尾の `/` を除き、変更後に再デプロイします。 |
| 6桁コードを入れても接続できない | 両端末のServer欄が同じHTTPS URLか確認します。GitHub Pagesでは、片方だけ空欄だと接続方式が異なります。Copy linkでも接続できます。 |
| 更新が画面に反映されない | Workerを再ビルド・再デプロイします。自分のGitHub Pagesも使っている場合は、そちらも更新し、両端末を再読み込みします。 |
| セッション数の上限になる | 保存できるセッションは1,000件です。使用していないセッションを元のTimekeeperで終了するか、期限切れのデータが自動削除されるまで待ちます。 |
| Error 1027／無料枠の上限 | Cloudflareでアカウント全体の利用量を確認します。無料枠が戻るまで中継による同期は利用できません。 |
| 会場Wi-Fiで中継サーバーにつながらない | 自分で中継サーバーを用意しても、会場Wi-Fiのファイアウォールが接続を妨げることがあります。その場合は、**携帯回線での接続を試してください。** |

## 公式資料

- [Workersのセットアップ](https://developers.cloudflare.com/workers/get-started/guide/)
- [D1コマンドとマイグレーション](https://developers.cloudflare.com/d1/wrangler-commands/)
- [Wrangler設定](https://developers.cloudflare.com/workers/wrangler/configuration/)
- [Workersの上限](https://developers.cloudflare.com/workers/platform/limits/)・[D1の料金](https://developers.cloudflare.com/d1/platform/pricing/)・[D1の上限](https://developers.cloudflare.com/d1/platform/limits/)

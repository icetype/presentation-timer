# Cloudflareで自分用の同期リレーを使う

日本語 · [English](cloudflare.en.md) · [README](../README.md)

GitHub Pagesの[Presentation Timer](https://icetype.github.io/presentation-timer/)を使いながら、2台の同期を自分のCloudflare WorkersとD1で中継できます。両端末が中継先へHTTPSで接続するため、端末同士が直接通信できないWi-Fiでも使える構成です。会場から中継先への接続が許可されている必要はあります。

無料アカウントと付属の `workers.dev` URLで始められます。独自ドメインの購入、Ubuntuの常時起動、ルーターのポート開放は不要です。Cloudflare側にも同じアプリが配信されます。

## 1. 準備する

1. [Cloudflareのアカウント](https://dash.cloudflare.com/sign-up)を作成します。Workers Freeで進めてください。無料での開始にクレジットカードは不要です。アカウントの2段階認証も有効にします。
2. [Node.js](https://nodejs.org/)の現在サポート中のLTS版をインストールします。このプロジェクトの最低要件は22.13以降です。
3. 最新のプロジェクト一式をダウンロード・展開し、**`package.json` があるフォルダー**でターミナルを開きます。`dist` フォルダー内ではありません。
4. 次を実行します。公開用ツールWranglerも、同梱のロックファイルで指定した版が入ります。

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

出力に表示される **`database_id`** を控えます。`--no-update-config` は設定ファイルの自動変更を止める指定です。次の手順で、同梱のテンプレートから設定します。

同名のデータベースを作成済みなら削除せず、次でIDを確認して再利用してください。

```sh
npx wrangler d1 list
```

## 3. 設定ファイルを用意する

ファイルマネージャーで **`wrangler.example.jsonc` を複製し、`wrangler.jsonc` に名前を変えます。** すでに設定済みの `wrangler.jsonc` がある場合は、そのファイルを使い続けてください。

`wrangler.jsonc` をテキストエディターで開き、`REPLACE_WITH_YOUR_D1_DATABASE_ID` を、先ほどのIDに置き換えて保存します。

次の設定は、そのままで使えます。

| 設定 | 値と役割 |
| --- | --- |
| `name` | `presentation-timer`。公開URLの一部になります。 |
| `main` | `dist/server/index.js`。次の手順で生成するプログラムです。 |
| `binding` | `DB`。変更しないでください。 |
| `migrations_dir` | `drizzle`。同梱のデータベース定義を使います。 |
| `workers_dev` | `true`。付属のHTTPS URLを使います。 |
| `triggers.crons` | `0 * * * *`。毎時、期限切れのセッションを削除します。 |
| `ALLOWED_ORIGINS` | `https://icetype.github.io`。GitHub Pagesの公開版から接続できます。 |

自分のGitHub Pagesからも使う場合は、`ALLOWED_ORIGINS` にそのオリジンを追加します。複数はカンマで区切ります。例えば `https://icetype.github.io,https://YOUR-ACCOUNT.github.io` です。**`/presentation-timer/` などのパスや末尾の `/` は含めません。** Cloudflare側のアプリからの同一オリジン接続は、自動で許可されます。

`wrangler.jsonc` とローカルの秘密情報ファイルはGitの追跡対象から除外しています。CloudflareのAPIトークンやログイン情報を、ソースや画面側のコードへ書き込む必要はありません。

## 4. ビルドして確認する

```sh
npm run check
npm test
npm run build
npm run validate:artifact -- --worker
npx wrangler deploy --dry-run
```

エラーがなければ次へ進みます。`--dry-run` は公開せずに配置用ファイルを確認するコマンドです。毎回 `npm run build` を実行することで、最新のアプリと日英HelpがWorkerに含まれます。

## 5. データベースを準備し、公開する

```sh
npx wrangler d1 migrations apply DB --remote
npx wrangler deploy
```

マイグレーションの確認が出たら、対象が先ほど作成したデータベースであることを確認して進めます。**`--remote` を付けてください。** 省略すると手元の開発用データベースだけに適用されます。

完了時に表示される **`https://presentation-timer.<自分のサブドメイン>.workers.dev`** の形式のURLを控えます。サブドメインの設定を求められた場合は、画面の案内に従って設定してください。

ブラウザーで、そのURLの末尾に **`/api/health`** を付けて開き、`"ok": true` が含まれる応答を確認します。この確認では、D1の接続と必要なテーブル・列も検査します。続けて、次の手順で実際の2台接続を確認してください。

## 6. GitHub Pagesの画面から接続する

**両端末で最新版のアプリを開き、ページを再読み込みしてから使ってください。** 自分のGitHub Pagesで公開している場合は、先に最新の `dist/` ファイルをアップロードします。古い画面側のコードでは、問い合わせ間隔も古いままです。更新や接続方式の切り替えは、発表の合間に行います。

1. 両端末で **[Presentation Timerの公開版](https://icetype.github.io/presentation-timer/)** を開きます。自分のGitHub Pagesで公開している場合は、両端末でそのURLを開きます。
2. Timekeeper側で **Connect → Server** を開き、発行されたWorkerのHTTPS URLを入力します。**`/api` や `/api/health` は付けません。** そのまま **Create session** を押します。
3. Presenter側でも **Connect → Server** に同じURLを入力し、Timekeeperに表示された6桁コードで **Join** します。Timekeeperの **Copy link** をPresenter側で開く方法なら、接続先のURLとセッション情報も自動で引き継がれます。
4. Timekeeperで **Start → Pause → Resume** を試し、Presenter側にも反映されることを確認します。反映には通常、最大約2秒と通信時間がかかります。確認後は **Reset** で最初の発表に備えます。

Server欄に独立したSaveボタンはありません。Create session／Join時に入力内容を使います。セッションを作成済みの場合はServer欄が隠れるため、別の接続方式から切り替えるときはTimekeeperで **End session**、Presenterで **Leave** を押してから設定してください。接続先の入力は、すべての新規タブに恒久保存される設定ではありません。

### Cloudflare側のアプリを開く方法

両端末で、発行されたWorkerのHTTPS URL自体を開いて使うこともできます。この場合は **Server欄を空欄**にして、通常どおりCreate session／Joinします。同じ場所にある中継が自動で選ばれます。

## 無料枠と日常の運用

中継方式では、各端末が応答を受け取ってから**2秒後**に次の状態を取得します。残り時間・超過時間は端末内で進みます。開始・一時停止・リセットはすぐ送信され、Presenterには次の取得時に反映されます。計時は共通の基準時刻に同期し、受信時にその時点の経過時間に追いつきます。通信失敗時は4秒、8秒、16秒、最大30秒と再試行の間隔を延ばします。

| 2台を接続する時間 | 定期的な取得の概算 |
| --- | ---: |
| 3時間 | 10,800回 |
| 6時間 | 21,600回 |
| 8時間 | 28,800回 |
| 24時間 | 86,400回 |

通信の応答待ち時間を含めない概算で、接続時の処理、操作、ページ配信などは別途加わります。Pause中や次の発表の待機中も、接続を維持していれば取得は続きます。共有を終えたら **End session** を押します。同じ接続で次の発表へ進む場合はResetだけで構いません。

2026年12月3日時点で、Workers Freeは**アカウント全体で1日100,000リクエスト**です。日本時間の午前9時にリセットされます。同じリレーを使う別会場や、同アカウントの他のWorkersの利用も合算されます。無料プランの上限に達すると同期要求がエラーになります。Cloudflareの管理画面で利用量を確認してください。

D1の無料枠は1日500万行の読み取り、10万行の書き込み、1データベース500 MBです。通常の時間取得ではデータベースへの書き込みは行いません。

### 保存とアクセスの範囲

- セッションは作成から24時間で利用できなくなります。期限切れデータは毎時の処理と新規作成時に削除します。Cronの反映には時間がかかる場合があります。
- 保存するセッション数には**1,000件の上限**があります。上限時は新規作成を拒否し、既存セッションの利用は続けられます。この上限は同時に1,000件を無料で運用できるという意味ではありません。
- 6桁コードは閲覧用です。操作には別の秘密キーが必要です。タイマーの設定名と進行状態はCloudflareに保存されます。
- CORSの許可オリジン設定やセッション数上限は、利用者の認証や大量アクセスの完全な防止にはなりません。匿名での大量作成・照会によって無料枠を消費される可能性は残ります。不特定多数向けに共用する場合は、利用者の制限や追加のアクセス対策を検討してください。

この構成は小規模な個人用の中継を無料で運用するためのものです。会場からCloudflareへ接続できること、端末をスリープさせずに同期が続くことを、本番前に確認してください。

## 更新するとき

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

自分のGitHub Pagesでも公開している場合は、そのリポジトリにも最新の `dist` ファイルをアップロードします。発表の合間に両端末で再読み込みしてください。`ALLOWED_ORIGINS` やCronを変更するときも、`wrangler.jsonc` を編集して再デプロイします。管理画面だけで変更すると、次のデプロイでローカルの設定に戻る場合があります。

## 困ったとき

| 症状 | 確認すること |
| --- | --- |
| `database already exists` | `npx wrangler d1 list` で既存IDを確認して使います。 |
| `/api/health` が503になる | `binding` が `DB` か、正しい `database_id` か、`migrations apply DB --remote` を実行したか確認します。 |
| GitHub Pagesから接続先を拒否される | `ALLOWED_ORIGINS` に、アプリのオリジン（公開版は `https://icetype.github.io`）が含まれるか確認します。余分なパスや末尾の `/` を除き、変更後に再デプロイします。 |
| 6桁コードを入れても接続できない | 両端末のServer欄が同じHTTPS URLか確認します。GitHub Pagesでは、片方だけ空欄だと接続方式が異なります。Copy linkでも接続できます。 |
| 更新後も問い合わせ頻度や画面が古い | Workerを再ビルド・再デプロイします。自分のGitHub Pagesも使っている場合は、そちらも更新します。両端末を発表の合間に再読み込みします。 |
| セッション数の上限になる | 使用していないセッションを元のTimekeeperで終了します。期限切れの掃除でも空きが戻ります。 |
| Error 1027／無料枠の上限 | Cloudflareでアカウント全体の利用量を確認します。無料枠が戻るまで中継による同期は利用できません。 |

## 公式資料

- [Workersのセットアップ](https://developers.cloudflare.com/workers/get-started/guide/)
- [D1コマンドとマイグレーション](https://developers.cloudflare.com/d1/wrangler-commands/)
- [Wrangler設定](https://developers.cloudflare.com/workers/wrangler/configuration/)
- [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- [Workersの上限](https://developers.cloudflare.com/workers/platform/limits/)・[D1の料金](https://developers.cloudflare.com/d1/platform/pricing/)・[D1の上限](https://developers.cloudflare.com/d1/platform/limits/)
- [workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)：独自ドメインなしで始められます。Cloudflareは重要な本番用途には独自ドメインやRouteを推奨しています。

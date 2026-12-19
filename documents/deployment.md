# 公開配置と復旧

#71の構成はLinux1台、Docker Compose、Caddyを前提とする。公開先の契約や実際のDNS設定は含まない。`pnpm test:recovery`で空の隔離環境への取得・復元を再現できる。テストは模擬応答を使い、有料モデルを呼ばない。

## 配置と初回公開

公開するのはCaddyの80/443だけとし、DB、Ory管理API、復旧用の制御サービスにはホストのポートを割り当てない。アプリとOryの外向き通信は専用ネットワークを使う。`mode: testing`ではその通信を遮断する。HTTPS入口は別のネットワークで受け付ける。

設定ディレクトリは環境ごとに作る。開発環境の`.env`・`.env.ory`・Identity・DB・鍵は読み込まない。配置名に開発用の`gestaloka-v3`は使えない。

1. LinuxにDocker Engine、Compose、Node.js、pnpmを用意し、リポジトリを配置する。
2. 次の内容を`profile.json`として用意する。`accessCidrs`は初代管理者が接続するIPだけにする。DNSの`play`、`admin`、`api`を同じサーバーへ向け、80/443を開く。

   ```json
   {
     "name": "gestaloka-production",
     "domain": "example.com",
     "mode": "production",
     "httpPort": 80,
     "httpsPort": 443,
     "accessCidrs": "203.0.113.10/32"
   }
   ```

3. `pnpm production init .deployments/production profile.json`を実行する。生成した`deployment.env`に公開環境専用のGoogle/Xの値を設定する。Googleは`https://api.example.com/self-service/methods/oidc/callback/google`、Xは同じパスの末尾を`twitter`とする。XはOAuth 1.0aのAPI Key/Secretを使う。画像の保存先（S3互換）の `OBJECT_STORAGE_ENDPOINT`・`OBJECT_STORAGE_BUCKET`・`OBJECT_STORAGE_ACCESS_KEY_ID`・`OBJECT_STORAGE_SECRET_ACCESS_KEY` も設定する。Cloudflare R2では `OBJECT_STORAGE_REGION` を省略（`auto`）し、トークンはそのバケットの読み書きだけに限る（[ADR-173](adr/ADR-173-object-storage-images.md)）。利用者向けのDiscordサーバーがあれば、招待URLを `DISCORD_INVITE_URL` に設定する。画面のヘッダーにDiscordのボタンが出る。値はWebのビルド時に埋め込むため、変えたら `caddy` を作り直す。GA4を使うときは[Webのアクセス解析](web-analytics.md)に従い、`GA_MEASUREMENT_ID` を設定する。
4. `pnpm production build .deployments/production`、`pnpm production up .deployments/production`を実行する。Caddyが証明書を取得する。
5. `https://api.example.com/auth/login`から本人がログインして利用登録する。最初の1人だけが初代管理者になり、その後は招待制となる。管理者はモデル、単価、上限、世界予算を設定する。開発費100ドルは公開環境の予算に流用しない。
6. Google/X双方のログイン、ログアウト、管理者の権限、管理画面を確認する。公開するときは`profile.json`の`accessCidrs`を公開対象へ変更し、`pnpm production render .deployments/production`の後に同じ`up`を実行する。

利用者画面は`https://play.example.com`、管理画面は`https://admin.example.com`、認証・API・MCPの入口は`https://api.example.com`となる。ブラウザー向けURLとOry内部接続先を分け、認証フローのフォーム・戻り先・発行者には公開HTTPS URLを使う。OryのCookieはこの環境の親ドメインに限定する。MCPクライアントの登録と権限は[管理MCP](mcp.md)を参照する。

## 外部プロキシ経由の公開

外部のリバースプロキシで公開HTTPSを受ける構成では、`profile.json` の `httpsPort` に利用者から見えるポートを指定します。Caddyを同じホストからだけ利用する場合は、配置先の `deployment.env` に次の値を設定し、通常の `render`・`build`・`up` で反映できます。

```dotenv
CADDY_BIND_ADDRESS=127.0.0.1
CADDY_HTTP_PORT=28080
CADDY_HTTPS_PORT=28443
CADDY_TLS_MODE=internal
```

`CADDY_TLS_MODE=internal` ではCaddyの内部CAが証明書を発行します。前段のプロキシにはそのCAを信頼する設定が必要です。`auto` はCaddyの自動HTTPSを使います。未指定時は本番で `auto`、試験環境で `internal` です。待受の指定を省くと、ポートはプロファイルの値、アドレスは本番で `0.0.0.0`、試験環境で `127.0.0.1` になります。再描画で生成される `BIND_ADDRESS`・`HTTP_PORT`・`HTTPS_PORT` はComposeが読み取ります。

## 接続障害のお知らせ

Cloudflare Workers の [gestaloka-outage](../infra/production/outage/wrangler.jsonc) は、`https://play.gestaloka.com/*` でブラウザーがHTMLを開くとき、画面の取得と `/api/health` の確認を並行して行う。画面が5xxを返したときや、APIがHTTP 200で `service: gestaloka` と `status: ok` を返さないときは、元のURLで専用のお知らせを返す。接続に失敗した場合や、10秒以内に画面の応答開始とAPIの確認がそろわない場合も同じ扱いとする。お知らせはキャッシュせず、再読み込みのたびに確認する。`/api/` 以下や画像、スクリプトの応答は差し替えない。

配備先に合わせて設定ファイルの `routes`、`HEALTH_URL`、`STRIPE_PORTAL_URL`、`SUPPORT_URL` を確認し、`npx wrangler@4.168.0 deploy --config infra/production/outage/wrangler.jsonc` で配備する。障害時の表示は `node --test tests/production/outage.test.mjs` で配信元の応答を模擬して確認できる。

## 公開APIの外形監視

Cloudflare Workers の `gestaloka-api-monitor` は毎分 `https://api.gestaloka.com/api/health` を確認する。リポジトリの設定は記録だけを行う。メール通知を使う配置では、再配備時も必ず通知用の設定ファイルを指定する。

```sh
npx wrangler@4.168.0 deploy --config <設定ファイル>
```

障害を調べるときは、Worker の Logs で `event` が `api_probe` の記録を開く。`at` は確認を始めた UTC 時刻で、`status` は HTTP ステータス、`cfRay` は取得できた `cf-ray` を示す。HTTP 応答が得られない場合は `status` と `cfRay` が `null` になり、`failure` に理由が入る。

`ok: false` が続いた区間の最初の失敗と、その後の最初の `ok: true` を探す。直前の成功から最初の失敗までに Tunnel が切断し、最後の失敗から次の成功までに再接続したかを、`cloudflared` のログと UTC で照合する。この方法で分かる時刻の精度は観測間隔に限られる。

### 主機の外からメールで異常と回復を知らせる

1. 監視専用のD1に `CREATE TABLE IF NOT EXISTS monitor(name TEXT PRIMARY KEY,data TEXT NOT NULL)` を実行する。Cloudflare Email Sendingで送信ドメインを設定し、受信先の確認を済ませる。
2. [記録用設定](../infra/production/api-monitor/wrangler.jsonc)をGit管理外に複製し、`main` をWorkerのソースに合わせる。`workers_dev` を有効にし、D1を `DB`、`send_email` を `EMAIL` としてバインドする。`vars` に `MAIL_FROM` と `MAIL_TO` を追加し、送受信をそれぞれのアドレスだけに制限する。秘密値 `REPORT_TOKEN` はWorkerのシークレットに設定する。
3. 制御サービスと [monitor.mjs](../infra/production/monitor/monitor.mjs) を更新する。監視スクリプトの隣の `keys/heartbeat.json` に `url`（WorkerのHTTPS URL）と `token`（同じ秘密値）を保存し、実行者だけが読めるようにする。毎分の `critical` が送るのは最後の保管検証成功と取得失敗の時刻だけ。D1の `host` 行の受信時刻が更新されることを確認する。

| 件名の識別子 | 異常を通知する条件                                             | 回復を通知する条件             |
| ------------ | -------------------------------------------------------------- | ------------------------------ |
| `api`        | 公開APIの確認が3回連続で失敗                                   | 正常な応答を確認               |
| `host`       | 主機の監視報告が5分以上途絶                                    | 報告を再び受信                 |
| `backup`     | 取得失敗、成功時刻が不明、または保管検証成功から14時間以上経過 | 新しい報告で保管検証成功を確認 |

同じ異常が続く間は重複送信しない。メール送信に失敗した場合は状態を確定せず、同じ状態が続けば次回に再試行する。取得開始だけではバックアップの回復としない。Cloudflare側で監視Worker自体やメール送信基盤が停止した場合は、この経路からは通知できない。

## サービスを稼働させたままデプロイする

`pnpm production up` は、稼働中の旧ワーカーへ新しいNPC手番の受付停止を求める。処理中の手番があれば、モデル応答と手番の確定を待ってからコンテナを交換する。4分以内に準備が整わなければ終了コード75を返す。旧ワーカーは処理を続け、遅れて届いた応答も保存する。

稼働中の環境で `pnpm production rollout <設定ディレクトリ>` を実行すると、起動確認が済んだAPIとビルド済みのWebへ、Caddyを再起動せずに転送先を切り替える。その後で旧APIを停止する。稼働中の `up` もこの手順を使う。APIコンテナを指定して操作する場合は、`pnpm production status <設定ディレクトリ>` で稼働中のAPIを確認する。

既存の配置を初めて切り替えるときは、管理者が `rollout <設定ディレクトリ> --initialize` を実行する。認証用の内部経路を更新するため、その回だけKratosを再起動する。ポートや基盤コンテナを変更する場合は、メンテナンス中に `stop` と `up` を使う。

停止準備に未対応の旧版が稼働中の場合も75で終了する。初回は、実行中の処理を完了させて旧ワーカーを停止した状態で新版を起動する。

## 担当NPCのMuse EmberをOpenRouter経由でGoogle Vertexに固定する

`LLM_NPC_MODEL=meta/muse-ember` と `LLM_NPC_OPENROUTER_VERTEX_ONLY=true` を設定します。認証にはOpenRouterのAPIキーを使います。`LLM_NPC_BASE_URL`、`LLM_NPC_VERTEX_PROJECT`、`LLM_NPC_FALLBACK_MODEL` は空欄にします。

Haikuを優先する場合は `LLM_NPC_MODEL=claude-haiku-5-5`、`LLM_NPC_FALLBACK_MODEL=meta/muse-ember`、`LLM_NPC_OPENROUTER_VERTEX_ONLY=true` を設定します。`LLM_NPC_BASE_URL` と `LLM_NPC_VERTEX_PROJECT` は空欄にします。Haikuから切り替わったときだけ、Muse EmberをOpenRouterの `google-vertex/global` へ送ります。

この設定は担当NPCの手番と時間差の受領判断、および出現個体の受領判断に適用します。Google Vertexが使えない場合は、OpenRouterからのエラーを受け取ります。

## 担当NPCとダイス判定をMeta Model APIに直接接続する

配置先の `deployment.env` に `META_API_KEY` を設定する。`LLM_NPC_PRIMARY_MODEL=muse-ember-1.1` を指定すると、担当NPCの主モデルは Meta Model API に `low` で送る。障害時や順番待ちが上限を超えたときは `LLM_NPC_MODEL` で指定した従来の専用モデルへ送り、その推論量は `LLM_NPC_REASONING_EFFORT` に従う。本番では `LLM_NPC_MODEL=claude-haiku-5-5` を使う。

生成モデルを使う作成の主モデルは `LLM_DICE_PRIMARY_MODEL=muse-ember-1.1`、推論量は `LLM_DICE_REASONING_EFFORT=medium` で指定する。`LLM_CREATION_DICE_MODEL` の指定がある場合は生成だけそちらを使う。接続失敗、HTTPエラー、受信断が起きるか、60秒のうちに応答を受け取り終えなければ、`LLM_DICE_MODEL=gpt-6.1-terra` で指定したモデルへ切り替わる。担当NPCの主モデルも、同じ条件で切り替わる。APIとワーカーをローリング配備して設定を反映する。

Muse Ember 1.1の費用台帳は、無料期間を2026年12月16日0:00 UTCまでとして、以降はMetaの公開単価を適用する。

## 担当NPCのMuse EmberをVertex AIに直接接続する

`LLM_NPC_MODEL=meta/muse-ember` を指定し、`LLM_NPC_VERTEX_PROJECT` にGoogle CloudのプロジェクトIDを設定します。`LLM_NPC_BASE_URL` は空欄にします。担当NPCの判断は、指定プロジェクトのグローバルResponses APIへ `muse-ember-1.0` として送ります。接続先をVertex AIに固定する場合は `LLM_NPC_FALLBACK_MODEL` も空欄にします。

プロジェクトではCloud Billing、Vertex AI API、Model GardenのMuse Emberを有効にします。APIとワーカーからGoogle Cloudのアプリケーションデフォルト認証情報（ADC）を参照できるようにします。Google Cloud外で動かすコンテナでは、ADCが参照する認証設定ファイルを読み取り専用でマウントし、コンテナ内のパスを `GOOGLE_APPLICATION_CREDENTIALS` に指定します。

費用台帳はResponses APIが返す入力・キャッシュ済み入力・出力トークンから計算します。1リクエストの入力が20万トークンを超える場合は、全トークンに長文単価を適用します。[Google Cloudの接続手順](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/partner-models/meta)

## 判断モデル

v9では、本人がその場で申請する製作（単品の購入や召喚石も含む）、技能の習得・発展、個数増加にサーバー側のJevが必要です。人物の即時の状態変更、対抗、隠密・捜索、要求、探索、対象を指定する観察にも同じ設定を使います。改名・訂正、同行、設計図の着工、場所の描写と現物の対応、通行や運行の可否、未確定の携行枠や消費効果もJevで照合します。抽選器では設定の審査、旧表の召喚先の確認、当選後の試みに使います。説明式の抽選器は設定者が非公開の候補を登録してから使えます。予約の開始と進行にもJevが必要です。新しい申請では条件文に対応する式を、多段の予約では各段の成果と要件を添えます。

OpenRouterのDecisions APIで使えるJevのモデル名を `LLM_DECISION_MODEL` に指定します。公開配置では管理画面にOpenRouterのキーを保存し、`deployment.env` にモデル名を設定して `api` と `worker` を作り直します。開発環境では `.env` にモデル名と `OPENROUTER_API_KEY` を設定します。

`LLM_DECISION_MODEL=gpt-6-luna,typesafe/jev-1.14` のようにコンマで区切ると、先頭のモデルから順に尋ねます（[ADR-211](adr/ADR-211-openai-decisions-first.md)）。`gpt-6-luna` はOpenAIのDecisions APIへ直接送るので、OpenAIのキーも保存します。管理設定の `monthlyCreditsUsd.openai` に月の上限をドルで入れると、生成モデルと合わせた利用額が上限を超えた後は、翌月まで次のモデルを使います。上限を入れなければOpenAIを使い続けます。失敗や回答拒否でも次のモデルへ進みます。

未設定、通信障害、必須の照合に回答がない場合は、理由を返し、抽選もSP消費も行いません。生成モデルへの切り替えはありません。判断モデルは[同じ手番の出し直し](adr/ADR-061-decision-model-and-repeated-applications.md)の照合にも使います。次は設定例です。

```dotenv
LLM_DECISION_MODEL=typesafe/jev-1.14
LLM_DECISION_REPEAT_THRESHOLD=0.80
```

プレイ中のサーバーで文章生成を使うのは、管理者がサーバー担当に指定した人物、召喚・昇格の記録がある人物、出現した個体が行動や受領を決めるときです。呼び出しの台帳では `npcDecision` に根拠の種類・参照先と利用目的を記録します。昇格の自動審査、登場する個体の持ち物や数量、他者への製作や技能の申請、物や場所の状態もJevで照合します。世界構築と参加時の生成は別の処理です。

### 判定資料の選別

[判定資料](gm-judgment-material-flow.md)は申請の対象と確定記録から選びます。各案の資料枠は24 KiBです。資料の選別と長文のプレビューには判断APIを使いません。旧版の `LLM_DECISION_MATERIAL_THRESHOLD`、`LLM_JUDGMENT_MERGE_GRAPH_ID`、`LLM_JUDGMENT_MERGE_ENABLED` は参照しません。

本人の過去の経験を意味検索でも補う場合は、APIとワーカーから到達できるローカルの埋め込みサービスを用意します。試験では `intfloat/multilingual-e5-small` を使いました。`JUDGMENT_EMBEDDING_URL` に384次元の正規化ベクトルを返す `/embed` のURL、`JUDGMENT_EMBEDDING_REVISION` にモデルと重みの版を設定します。本文の断片と申請文をこの接続先へ送ります。[サービスの起動と入出力](https://huggingface.co/docs/text-embeddings-inference/quick_tour)

ワーカーは、本人の出来事と、状態を成立・終了させた時点の記録を順次索引化します。更新前の記録にも同じ処理を適用します。モデルを替えるときは版も更新してください。意味検索の結果は、対象ID・同系列・検索語から得た資料と合わせて選別します。索引の準備中や埋め込みサービスの停止中も、既存の検索経路で判定を続けます。

### 製作の判定時間を調べる

APIの環境変数 `GESTALOKA_JUDGMENT_TIMING=1` を設定して起動すると、`apply` の `generate` で1秒未満の要求も含めて `judgment-timing` を標準出力に記録します。既定ではこの追加出力はありません。1秒以上の要求は従来どおり標準エラーの `slow-request` でも確認できます。

`stages` の値はミリ秒で、同じ要求内の同じ項目は累計です。追加出力はイベント名と以下の時間だけを含みます。

| 項目                                        | 計測範囲                                                                                              |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `judgment.total`                            | 製作の申請を受けてから、再送の確認や結果の保存を含めて処理を終えるまで。HTTPやCLIの往復は含みません。 |
| `judgment.lawSelect`、`judgment.lawConfirm` | 指定した拡張の取得と適用範囲の確認、抽選前の再照合。通常の製作では記録しません。                      |
| `judgment.facts`、`judgment.selection`      | 現在の資料の取得、経験の検索と資料の選別・復元。                                                      |
| `judgment.jev`                              | 製作の固定質問の照会。通信や利用記録の処理を含みます。                                                |
| `judgment.lean`                             | Lean実行系への要求から応答まで。待ち行列とプロセス間の通信を含みます。                                |
| `judgment.roll`、`judgment.commit`          | 製作の抽選と成否の確認、申請中の世界の変更の確定処理。後日の受領待ち時間は含みません。                |

通らなかった処理の項目はありません。例えば確定済みの申請の再送では合計だけが残ります。合計は各区間を含み、Leanの時間は法則の確認や抽選などにも含まれるので、項目を足して合計を求めることはできません。

## 秘密情報

生成した設定と制御用の永続ボリュームは管理者だけが読める場所に置く。設定ファイルをGitやイメージへ含めない。モデルのAPIキー、監視Webhook、バックアップ認証情報は保存時に暗号化し、通常の取得APIへ返さない。

制御サービスだけがDocker socketを持つ。この権限はホストの管理権限に相当する。公開ポートを作らず、APIからは専用トークン付きの内部接続だけを受け付ける。アプリとワーカーにはDocker socketを渡さない。

| 処理                    | 必要な認証情報と用途                                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| API（切り替え先を含む） | Stripeの決済鍵とWebhook署名用の秘密値で契約と通知を扱う。退会とバックアップの要求を制御サービスに送るときは専用トークンを使う               |
| ワーカー                | 日次SPの上限はDBの支払い済み条件から読む。決済鍵、Webhook署名用の秘密値、制御サービス用トークンは渡さない                                   |
| 制御サービス            | 復旧、退会処理、契約照合に必要な設定は管理用ボリュームの `/state/deployment.env` から読む。このファイル全体をコンテナの環境変数に展開しない |
| 自動監視                | 必要な操作だけを許可した専用のMCPクライアントと監視報告用の秘密値を使う。管理者個人の許可を監視やゲーム内AIと共有しない                     |

管理者のログインに使うアカウントや決済・クラウドの管理には多要素認証を使う。端末を紛失した場合は別の端末から管理画面の `/operations/mcp` を開き、該当する許可を取り消す。クライアント全体を止めるときは、そのクライアントを無効にする。[MCPの失効と再開](mcp.md#失効と再開)も確認する。

バックアップ先には環境専用のS3バケット・prefixか、配備先ホスト内の保存領域を指定する。公開環境からS3へ接続する場合はHTTPSを使う。S3認証情報とResticのパスワードは別の安全な場所にも保存する。バックアップにはアプリの暗号鍵を含める。Resticのパスワードは別途保管する。

## 運用API

バックアップもほかの運用操作と同じ`Operations.execute`を使う。本人の管理者権限、BAN、要求IDと内容の一致を確認し、理由と結果を監査へ残す。受付をDBへ確定してから制御サービスで処理を始める。同じ要求IDの再送で取得・復元を繰り返さない。

| 操作                | 内容                                                             |
| ------------------- | ---------------------------------------------------------------- |
| `backups.read`      | 設定版、保管先、間隔、保持期間、実行中かを取得。秘密値は返さない |
| `backups.configure` | 設定全体と秘密値、`expectedVersion`、理由を指定                  |
| `backups.create`    | 理由を指定して取得を要求し、ジョブIDを受け取る                   |
| `backups.list`      | スナップショットを50件ずつ取得。`before`に返された`next`を渡す   |
| `backups.jobs`      | 取得・復元・設定のジョブを50件ずつ取得                           |
| `backups.job`       | ジョブIDで段階、完了・失敗、操作した人と理由を取得               |
| `backups.restore`   | 一覧の完全なスナップショットIDと理由を指定して復元               |

設定には`enabled`、`intervalHours`、`retentionDays`、`repository`、`password`を指定する。S3を使う場合は`repository`に`s3:`で始まる保存先を指定し、`accessKey`、`secretKey`、`region`を加える。ホスト内の保存は`repository: "local"`で指定する。管理画面では「配備先ホスト内」を選ぶ。`enabled: true`にすると定期取得を始める。手動取得は保存先を設定すれば利用できる。取得時は暗号化し、同じ配置の保持期間外のスナップショットを整理して保管データを検証する。

管理画面の`/operations/backups`とMCPも同じAPIを使う。サーバー上では`pnpm production controller <設定ディレクトリ> <操作JSONファイル>`でも操作できる。これはOSの管理権限による復旧手段で、実行者を`null`、理由と結果を独立した制御記録へ保存する。操作JSONには`requestId`も指定できる。秘密値を含むJSONファイルは権限を制限し、設定後に削除する。

## メンテナンス中の配備と管理修正

1. `paused: true` で、管理修正の期限を指定していない状態にする。旧版から更新する場合は、先に `pnpm production backup-controller <設定ディレクトリ>` でバックアップ制御サービスだけを更新する。ホスト内に保存する場合は、同じホストで `backups.configure` を実行し、`repository: "local"` を設定する。
2. 旧版の到着・期限処理も止めるには、配備先のComposeで `worker` と `caddy` を停止し、ホストの運用コマンドから `backups.create` を実行する。制御サービスは取得前に停止していた両サービスを停止したままにする。ジョブの完了と `backups.list` のスナップショットIDを確認したら、`pnpm production build` と `pnpm production up` で全体を更新する。先に全体をビルドすると、バックアップ後のサービス再起動で新しいイメージが使われることがある。
3. 新版の起動と既存履歴の読み取りを確認する。`paused: true` のまま `worldEditsUntil` を指定し、対象を読み直して依存版と理由付きで管理修正を確定する。修正後に対象を再読し、期限を外す。プレイヤー向けに公開する準備ができたら `paused` を解除する。

旧版へ切り戻す場合は、新版で `worldEditsUntil` を外してから切り替える。反映前のデータに戻す場合は、手順2で確認したスナップショットを使う。

ホスト内のスナップショットは同じホストでの配備・データ修正の復元点として使える。ホスト障害に備える場合は外部の保存先を使う。

## 取得と復元の境界

通常稼働中に[同じBtrfsサブボリュームから取得する設定](#プレイを続けながら取得する)を使うと、サービスを動かしたまま保存できる。未設定の配置とメンテナンス中の取得では、新たな推論・世界確定を停止し、管理修正の期限を外す。ログイン・閲覧・管理操作の入口も止める。ワーカーは送信済みAPI応答と計算額を保存し、次の推論・確定の前で保留する。応答の回収が終わってからワーカー、Ory、Neo4jを停止する。回収を待つ間はジョブの進捗を制御サービスに残す。取得前から運用を停止していた場合は、取得後も停止を保つ。

取得する一組は次のとおり。

| 対象                                | 保存する内容                                                       |
| ----------------------------------- | ------------------------------------------------------------------ |
| アプリのPostgreSQL全体              | 権限、監査、費用記録、処理の途中状態、シーン、チェックポイント     |
| KratosとHydraのPostgreSQL           | Identity、連携済みログイン方法、OAuthクライアントと鍵              |
| Neo4jのデータとトランザクションログ | 共有グラフ、履歴、receipt、内部認証情報                            |
| 実行用・Caddyのボリュームと必要な鍵 | 実行用ファイル、証明書データ、アプリ・Ory・Neo4jの復号に必要な鍵   |
| manifest                            | 形式版、取得元、時点、各ファイルのハッシュ、停止前の状態と実行対象 |

画像は画像の保存先にあり、この一組に含めない。DBには画像の名前だけがあり、保存先の画像は退会のとき以外は消さないので、どの世代へ戻しても読める。退会した人の画像は、復元後の再適用で行と一緒に消える。

取得のために停止したサービスだけを再起動し、設定先へ暗号化して保存する。もとの運用設定が稼働中であれば、停止前に処理中だった対象を保存状態から再開する。未確定のAPI送信は予約額を残し、自動再送しない。

復元は保管データとファイルの検証を終えてから書き換えを始める。復元先の配置名、ドメイン、バックアップ先の接続、制御トークン、PostgreSQL接続用パスワードは維持し、アプリ・Ory・Neo4jの復号に必要な鍵を復元する。別ドメインへの復元ではCaddyの証明書を持ち込まない。APIの起動後、receiptを使う既存の再開処理でDB間の確定差異を照合する。取得時か復元開始時に運用停止中だった場合は、復元後も停止を保つ。

復元したら`pnpm production sync <設定ディレクトリ>`を実行して、制御サービスが復元した鍵をホストの設定へ同期する。その後の再配備には同期後の設定を使う。公開環境へ戻す前に、Identity、権限、参加対象、シーン、費用、未確定送信を確認する。

### 月額プランの契約とSPを復元後に照合する

月額プランを扱う配置では、復元先への外部からのアクセスを止め、メンテナンス中に復元する。退会台帳の再適用と鍵の同期が済んでから、公開を再開する前に次の手順で照合する。Stripeの鍵と署名用の秘密値は復元先で別途設定する。本番データを使う隔離訓練から本番のStripeには接続しない。

1. `{"action":"billing-reconcile"}` を操作JSONファイルに保存し、復元先で `pnpm production controller <設定ディレクトリ> <操作JSONファイル>` を実行する。新しい申込みの受付状態や対象の世界は変更しない。
2. `applied` は照合して反映した顧客数、`review` は自動反映を見送ったStripe顧客IDの一覧。結果は運営者だけで扱う。Stripeの顧客に保存した利用者ID、復元先の利用者と同意記録、既存の顧客との対応を確認する。本人が不明な場合や対応が競合する場合は、自動でアカウントを作り直したり別の人に結び付けたりしない。
3. 支払い済み期限、日次SP上限、解約予定を確認する。最新の請求が未払いなら復元先に残る支払い済みの条件を維持する。復元点より後の支払いがあるのに条件が確認できないときは、請求履歴を個別に確認する。照合はStripeを読み取るだけで、再実行しても請求やSPの加算は行わない。
4. 復元した当日のSP消費はそのまま差し引く。復元点以降に失われた消費履歴はStripeからは復元できないため、推定で補正しない。要確認の契約を運営者が確認してから公開を再開する。

### プレイを続けながら取得する

Linuxで、同じBtrfsサブボリュームの中にデータを置く配置が対象。通常の手動取得と定期取得に同じ設定が効く。復元には引き続き停止が必要。

1. 専用のBtrfsを用意し、制御サービスが作る一時サブボリュームを削除できるようにする。隔離試験では専用ファイルシステムを `user_subvol_rm_allowed` でマウントする。例として `/srv/gestaloka/live` を1個のサブボリュームにする。複製が残る間の変更分の空き容量も確保する。
2. 既存の配置では、先に復元できる保存世代と元の設定を確保する。初回だけ計画停止し、DBを含む全サービスが止まった状態で、名前付きボリュームの中身を所有者と権限を保って `live` 直下の同名の通常ディレクトリへコピーする。対象は `app-data`、`identity-data`、`graph-data`、`runtime-data`、`caddy-data`、`caddy-config`。子サブボリュームや別マウントの内容は一緒に複製されないため使わない。先に空の保存先で起動しない。
3. `deployment.env` に `BACKUP_BTRFS_LIVE=/srv/gestaloka/live/` のように末尾のスラッシュを含めて指定する。新しい制御サービスを含めて配置し直し、公開を再開する前にマウント先、認証、世界と手番を確認する。問題があれば書き込みを再開する前に元の設定とボリュームに戻す。
4. 取得時は6ディレクトリを同時に複製する。外部通信を遮断したPostgreSQLで複製側のWALを適用してダンプを作り、Neo4jはデータとログをまとめて保存する。取得時点より後の更新は次の世代に入る。復元時はDBの障害復旧と同じく、処理中のジョブや未精算の送信を確認する。

通常稼働中に複製が失敗しても停止方式には切り替えない。取得中はディスク負荷が上がり得る。公開経路での応答と取得結果を確認する。既存の暗号化、保管期限、退会台帳との照合は共通。

## 失敗時

### 応答の分からないLLM呼び出し

ワーカーは、予約から30分を過ぎても精算されていないLLM呼び出しを、原因を問わず予約額で精算する（[ADR-116](adr/ADR-116-llm-settlement-limit.md)）。費用レポートでは計算額が予約額と同じで、使用量のない呼び出しになる。予算の使用額は変わらない。精算するまで、その呼び出しで止まった参加は play 監視が再開しない。精算した後は、play 監視の再開か `jobs.resume` で、新しい呼び出しとして進む。

### STORIESの掲載停止

サーバー管理者による作品と各話の確認・停止・解除、画像のキャッシュ削除、復元時の照合は[権利侵害の申出への対応](story-review.md)を参照する。

### 退会の受付と復元前の照合

本人はアカウント設定の「退会を申請する」から、対象の人物と作品を確認する。公開を続ける作品を選んで確定すると、本人用の受付番号と状況確認リンクを発行する。窓口で申請を受けた場合は3日以内に返信し、本人がログインできれば同じ画面に案内する。ログインできない場合は運営が別途本人確認を行い、対象の全世界と公開を続ける作品を本人に確認してから受け付ける。パスワードや端末の認可情報は求めない。

運営は `pnpm production controller <設定ディレクトリ> <JSONファイル>` で次の操作を行う。申請を代行するファイルには確認した内部IDだけを指定し、公開のIssueやプレイ履歴に置かない。

| 操作                         | JSONファイルの内容                                                                                                                                  |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 未完了の受付を見る           | `{"action":"withdrawal-pending"}`。次の50件は最後の受付番号を `after` に渡す                                                                        |
| 本人確認済みの申請を代行する | `action` を `withdrawal-confirm` にし、アカウントIDを `user`、照合したKratosのIDを `identity`、公開を継続する本人の作品IDの配列を `keep` に指定する |
| 個別確認を完了する           | `{"action":"withdrawal-review","receipt":"<受付番号>","confirmed":true,"rules":[]}`。引用を修正する場合は下記の指示を `rules` に入れる              |

受付一覧の `structured_at` は、本人との対応が取れるサーバーデータを処理した時刻を示す。運営は、帰属が記録されていない引用、本人が申し出た会話中の個人情報、運営が管理するサイトやSNSへの転載を確認する。必要な取り下げを行ってから個別確認を完了し、受付番号に対応する窓口の連絡先へ結果を知らせる。申請者は状況確認リンクでも進捗を読める。

引用の修正指示は、記録の種類 `source`、主キーを文字列で並べた `key`、JSON中の文字列を指す `path`、消す範囲の `start` と `length`、文字列全体の修正前後のSHA-256（UTF-8の小文字16進数）を表す `before`・`after` で指定する。範囲はUnicodeコードポイント単位で先頭を0とし、置換後の表記は `［削除済み］` とする。対象は生成要求・応答（`generationRequest`・`generationResponse`）、検品記録・根拠・評価結果（`inspection`・`inspectionEvidence`・`evaluation`）、シーン・会話（`scene`・`chat`）、操作結果（`operationResult`）。検品の根拠のキーはmanifestのID・位置の順、ほかは記録IDを指定する。原文は退会台帳に保存しない。

退会台帳の標準の保存先は認証用PostgreSQLの `ory` データベース。アプリ、Kratos、Hydraの復元対象とは独立している。ホスト障害に備える場合は、制御サービスの `WITHDRAWAL_LEDGER_DATABASE_URL` に独立して維持するPostgreSQLを指定するか、[専用WorkerとD1](#退会台帳をcloudflare-d1に置く)を使う。別ホストに復元するときも元環境の最新の台帳に接続する。台帳との対応を検証できない世代や、個別確認が済んでいない受付がある世代は公開を再開できない。照合を終えてから復元を再実行する。

保存先を変更した場合、旧保存先の接続情報は制御サービスで暗号化し、その配置の期限処理に使う。最後の世代と参照されなくなった保管データの消去を確認した後に接続情報を破棄する。運営は旧保存先の消去を確認できるまでアクセス権を維持する。旧保存先が読み取れない間は最終完了を通知しない。

処理中のサービス停止や制御サービスの再起動が起きた場合は、進捗とジョブIDを残し、同じ復元を自動でやり直さない。復元中の失敗では、新しい要求IDと理由で同じスナップショットから復元し直す。必要な設定の修正と再復元以外の処理は止める。

取得だけが失敗してサービスが停止した場合は、`pnpm production recover <設定ディレクトリ> <ジョブID>`で停止前の状態へ戻せる。復元の途中で失敗したデータにはこの操作を使わない。制御サービスにも接続できないときは、サーバー管理者がDockerと制御用ボリュームの状態を確認する。制御用ボリュームを消したり、古いアプリDBで上書きしたりしない。

初代管理者の復旧には既存の`ops:recover-admin`と同じ専用CLIを公開環境のAPIコンテナ内で使う。最後の有効な管理者を画面から降格・BANすることはできない。

### 退会台帳をCloudflare D1に置く

1. 運営環境ごとにD1を作り、[初期スキーマ](../infra/production/withdrawal-d1/schema.sql)を適用する。[専用Worker](../infra/production/withdrawal-d1/worker.mjs)にそのDBを `DB` としてバインドし、`nodejs_compat` を有効にする。十分長いランダムな秘密値をWorkerのシークレット `LEDGER_TOKEN` に設定する。
2. 既存の台帳を移す場合は、退会の受付・審査・期限処理と復元が並行しない状態で、元の台帳の3表と掲載判断の `story_review`（作成済みの場合）を移す。台帳ID、旧世代との対応、復元期限も引き継ぐ。時刻はUTCのミリ秒付きISO形式、UUIDは小文字、`keep` と `rules` はJSON配列として保存する。移行前後の内容を照合し、旧環境からの書き込みを止めてから切り替える。ゲームの復元に合わせて台帳を過去に戻さない。
3. 制御サービスの `deployment.env` にWorkerのHTTPS URLを `WITHDRAWAL_LEDGER_D1_URL`、同じ秘密値を `WITHDRAWAL_LEDGER_D1_TOKEN` として設定する。両方を省略するとPostgreSQLを使う。D1の設定が不完全な場合や通信に失敗した場合、PostgreSQLへ自動で切り替えない。
4. 再公開前の照合から再開まで、D1の `withdrawal_authority.restoring` に処理の識別子が残り、同じ台帳の退会記録の変更を拒否する。制御サービスの強制終了などで識別子が残った場合は、他のホストも含めて復元処理が止まっていることと公開停止を確認する。対象の台帳IDと識別子が一致する行だけを確認して `restoring` をNULLに戻し、再度照合してから復元をやり直す。

# 管理MCP

管理者がクライアントを事前登録し、本人がOryでログイン・同意してから利用する。MCPの認可仕様は2026-07-28、SDKは`@modelcontextprotocol/server`・`client`の2.3.1を使う。HTTPの入口は`/mcp`。アプリの運用処理を呼び出す構成とし、MCP専用の世界確定経路は作らない。

## 登録と接続

管理者は共通APIの`mcp.clients.put`へ次の値を渡す。初回の`expectedVersion`は0、変更時は`mcp.clients.list`で得た版を使う。`clientId`には新しいUUIDを指定する。

```json
{
  "operation": "mcp.clients.put",
  "clientId": "生成したUUID",
  "expectedVersion": 0,
  "reason": "世界の説明と費用確認に利用",
  "configuration": {
    "name": "手元のLLM",
    "enabled": true,
    "redirectUris": ["http://127.0.0.1:18984/callback"],
    "scopes": ["worlds.list", "worlds.read", "worlds.graph", "costs.read"],
    "worldIds": null
  }
}
```

callbackは接続するクライアントが指定する値に合わせる。クライアント側にはMCPのURL、発行したclient ID、必要なscopeを設定する。公開環境のURLは`https://api.<ドメイン>/mcp`、開発環境は`http://127.0.0.1:3000/mcp`となる。公開クライアントとして認可コードとPKCE S256を使い、client secretは発行しない。

接続に必要なscopeは`mcp.connect`。操作には、登録した範囲内でその操作のscopeも必要となる。初回の検出で接続用scopeだけを要求したクライアントには、操作時にHTTP 403と`WWW-Authenticate`で追加のscopeを示す。追加の本人同意後は、同じ業務要求IDで再送できる。自動登録口は有効にしない。

本人の同意画面はクライアント名、要求scope、対象の世界を示す。一般ユーザー、BANされた人、無効なクライアント、登録外のscope・リソースは管理MCPを利用できない。認証・同意は操作の成功を意味せず、世界構築等の受付後は返されたIDでジョブの状態を確認する。

## ChatGPTの読み取り接続を継続する

MCPは保護リソースのメタデータとHTTP 401の `WWW-Authenticate` で、接続用の `mcp.connect` と更新用の `offline_access` を案内する。クライアントが `offline_access` を要求しない場合は、同意画面を表示する前にサーバーがこのscopeを加えて認可をやり直す。既存の許可には更新権限が加わらない。定期実行に使う接続は次の手順で移行する。

1. 管理者は、発行者の `/.well-known/openid-configuration` で `scopes_supported` に `offline_access`、`grant_types_supported` に `refresh_token` があることを確認する。Hydraの対象クライアントでも `scope` と `grant_types` にそれぞれ同じ値があるか確認する。
2. ChatGPTでアプリを再接続する。同意画面に「継続利用を許可」が表示されることを確認する。接続後もChatGPTが更新に対応していない場合は、[OpenAIの手順](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)に沿って同じMCPのURLとクライアントIDでアプリを作り直し、メタデータを再取得する。定期実行の接続先も確認する。
3. 本人がクライアント名、読み取り操作、対象の世界を確認し、「継続利用を許可」を選ぶ。「今回のみ」を選ぶと、アクセストークンの期限が切れたときに再認証が必要になる。「拒否する」を選ぶと新しい許可は発行されない。
4. 管理者は `mcp.grants.list` で新しい許可に `offline_access` と `stories.stats` があることを確認する。ChatGPTから1時間ごとに3回、毎回新しい `requestId` で `stories_stats` を呼び、初回のアクセストークンの期限後も再認証なしで読めることを確かめる。認可コードやトークンの値は記録しない。

## API・ツール・scopeの対応

共通操作はすべて`POST /api/operations`で扱う。MCPでは同じ操作名の`.`を`_`に置き換えたツールを公開し、scopeには元の操作名を使う。契約の`Operation.options`から全ツールを生成し、試験で一覧の一致を確認する。入力から`operation`を除き、`requestId`を付けて呼び出す。

| 対象                       | 共通操作の例                                                          | MCPツールの例                                                         |
| -------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 世界構築・進行・履歴       | `worlds.create`、`worlds.command`、`worlds.records`                   | `worlds_create`、`worlds_command`、`worlds_records`                   |
| グラフの読取・管理修正     | `worlds.graph`、`worlds.edit`                                         | `worlds_graph`、`worlds_edit`                                         |
| 公開・参加・プリセット     | `worlds.configure`、`worlds.join`、`presets.put`                      | `worlds_configure`、`worlds_join`、`presets_put`                      |
| 人物のリスポーン           | `worlds.disableActorRespawn`                                          | `worlds_disableActorRespawn`                                          |
| 人物の日次SPの補填         | `worlds.grantDailySp`                                                 | `worlds_grantDailySp`                                                 |
| 費用・設定・上限           | `costs.read`、`models.put`、`worldBudgets.put`                        | `costs_read`、`models_put`、`worldBudgets_put`                        |
| 特商法表記・公開の切替     | `commerceDisclosure.put`、`commerceDisclosure.publish`                | `commerceDisclosure_put`、`commerceDisclosure_publish`                |
| 有料プランの受付と対象     | `billing.read`、`billing.put`、`billing.stop`                         | `billing_read`、`billing_put`、`billing_stop`                         |
| ユーザー・任命・招待・監査 | `users.ban`、`users.role`、`invites.create`、`audit.list`             | `users_ban`、`users_role`、`invites_create`、`audit_list`             |
| ジョブ・停止・監視・通知   | `jobs.resume`、`runtime.put`、`monitor.samples`、`monitorWebhook.put` | `jobs_resume`、`runtime_put`、`monitor_samples`、`monitorWebhook_put` |
| バックアップ・復元         | `backups.create`、`backups.restore`、`backups.job`                    | `backups_create`、`backups_restore`、`backups_job`                    |
| MCPの登録・許可管理        | `mcp.clients.put`、`mcp.grants.revoke`                                | `mcp_clients_put`、`mcp_grants_revoke`                                |

読取、設定、実行、復元、任命にはそれぞれのscopeを指定する。管理者という理由で不足するscopeを補わない。秘密情報の変更も書込専用の共通APIを使い、キー・バックアップのパスワード・Webhookの秘密値を読取結果へ含めない。費用は使用量と適用単価からの計算額であり、請求額ではない。

`worldIds: null`は世界を限定しない設定、配列は許可する構築セッションのIDを表す。限定時に指定できるのは世界の参照・編集・進行・参加・公開管理、世界予算、費用、ジョブ、STORIESのscopeとなる。STORIESの読取には、管理者本人がその世界にプレイヤーを持つことも必要となる。費用・ジョブの一覧は、許可された`worldId`で絞って取得する。新しい世界の作成とサービス全体の運用操作には、世界を限定しないクライアントを使う。

## 読取と直接編集

`worlds.read`で世界を確認し、`worlds.graph`でノード、関係、履歴、receiptを取得する。ノードと関係のIDを起点に必要な範囲を辿る。一覧は50件ずつ返し、`next`を次の`after`へ渡して続きを取得する。ノード参照が`null`でも、不存在や否定が世界内で確定したことにはならない。

出現設定（発生用ノード）は、`query`に`{"kind":"nodes","spawn":{"name":"呼称など","place":"場所の名前かID"}}`を渡して探す。`name`は呼称・説明・本文の部分一致、`place`は設定を直接結んだ場所のIDか名前の完全一致で、どちらか一方でもよい。物・人物に結んだ設定と、掲示の依頼だけで現れる設定は`name`で探す。道も滞在の記録もない場所も`place`では見つからないので、`name`で探す。`name`だけで探した結果が空なら該当なしだが、`place`を渡した結果が空でも、設定がないとは限らない。続きは同じ`spawn`のまま`after`へ`next`を渡す。検索は10秒で打ち切り、空の結果と区別して`READ_FAILED`を返す。返った`id`は`kind: "node"`と`kind: "relations"`に渡し、配置・出現上限・外見と、`dependencies`の設定版を確かめる。

編集時は読取結果の`dependencies`、変更差分`changes`、時点`at`、理由を`worlds.edit`へ渡す。ノードの改訂と関係の終了には、その対象を読んだ依存版が必要となる。型、接続、関係の意味を検証し、競合した場合は確定せずに再取得を求める。過去の履歴は保持し、新しい出来事・関係を改訂時点より前へ挿入しない。

これは管理者が提出する修正であり、人物の行動を代行する処理ではない。内部の指示・読取・推論を世界内の`see`・`interpret`へ自動保存しない。編集者、理由、差分、確定ID、要求のハッシュをreceiptと監査に残す。グラフ確定後に通信が切れても、同じ要求IDと内容で再送すれば保存済みの確定を使う。

### 掲示板の依頼の型

掲示板に依頼を貼り続けるには、`worlds.edit` で依頼の型を足す（[ADR-193](adr/ADR-193-commission-board.md)）。型は `type: "commission"` の script で、本文が依頼文になる。`commission.item` に納める品の呼称と個数（1〜20）、`commission.reward` に1個あたりの報酬を書く。報酬が通貨なら `seriesId` と `unitsPerSlot` も書く。

```json
{
  "id": "新しいUUID",
  "kind": "script",
  "type": "commission",
  "text": "西の街道の灰色狼を退治し、牙を持ち帰ってほしい",
  "commission": {
    "item": { "label": "灰色狼の牙", "count": 2 },
    "reward": {
      "label": "ゲスタ",
      "count": 30,
      "seriesId": "通貨の系列ID",
      "unitsPerSlot": "unlimited"
    }
  }
}
```

同じ差分で、次の関係を足す。

- 掲示板の場所から型へ `status/content`。
- 型から行き先の場所へ `status/about`、`text` は `commission-at`。行き先は複数置ける。
- 型から、行き先で必ず現れる個体の発生用ノードへ `status/about`、`text` は `commission-spawn`。発生用ノードは確率0でもよい。品はその個体の死亡ドロップ（`spawn-death`）や取引（`spawn-trade`）で手に入るようにし、呼称を型の品とそろえる。死亡ドロップの品は「呼称：説明」の名前で現れ、「：」より前の呼称が型の品の呼称と同じなら納められる。死亡ドロップで品を得る依頼は、本文に「退治」のように倒すことを書く。「追い払う」と書くと、GMは攻撃を傷を負わせる行動と判定し、個体が死なないことがある。

掲示板で誰かが周囲を検索すると、型と行き先の組のうち、依頼が開いていない組から20件まで貼られる。掲示板ごとに件数を変えるには、掲示板の場所の existence に `commissionLimit`（1〜20）を書く。型を外すときは掲示板からの `status/content` を終える。募集期限は掲載から24時間。先着1人が受注すると期限は受注から24時間に延び、本人だけが納品できる。1人が同時に受けられるのは世界ごとに1件まで。辞退すると残りの品を再募集する。完納した型と行き先の組は、その掲示板で6時間抽選から外れる。

## 失効と再開

MCP要求ごとにHydraのトークンの有効性、対象リソース、クライアント、本人、scopeを確認する。接続後のBAN・降格・クライアント無効化・scope縮小・許可取消を反映する。`mcp.grants.list`で本人の同意による許可を確認し、`mcp.grants.revoke`で取り消す。クライアント全体を止める場合は`mcp.clients.put`の`enabled`を`false`にする。

受付済みの世界処理にも許可を対応付け、失効後は次の推論・世界確定を止める。送信済み応答と費用は保存する。管理者が新しい認可で`jobs.resume`を実行した場合は、元の利用者の資格を確認した上でその認可を使い、保存済み処理から再開する。バックアップによる一時停止からの自動再開では元の認可も確認し、失効した許可を復活させない。

業務要求の再送には同じ`requestId`を使う。受け付けた内容と異なる再利用は拒否し、同じ操作の受付・確定・費用を重ねない。監査には操作した人に加え、MCPクライアントと許可のIDを残す。

`requests_read`は`id`で本人の要求の受付結果を照会する。`requests.read`と元の操作の両方のscopeが必要となる。未受付・受付待ち・受付済み・失敗を区別し、秘密値と元の入力を返さない。管理画面の操作と再読み込み後の確認は[管理画面の操作](operations-auth.md#管理画面の操作)を参照する。

対象者の記録を照合する照会の応答は、保存も複製もしない。同じ`requestId`で再送しても、その時点の権限を確かめて読み直すため、内容は前回と変わり得る。`requests_read`が返すのは受付の事実だけになる。

- 読めた照会は`state`が`accepted`、`result`が空の`{}`。0件だったという意味ではない。
- 読めなかった照会は、権限不足や存在しない世界を含めて`state`が`pending`、`outcome`が`denied`となり、理由を`code`に示す。一度読めた照会も、同じIDの再送が読めなければこの状態へ戻る。
- 同時に進める照会はAPIのプロセスごとに2件まで。超えると`READ_BUSY`（HTTP 503）を返す。時間切れになった読み取りも、裏で終わるまで1件に数える。

応答の`observedAt`は読み取りを始めた時刻、`completeness`は読み取りが終わったかを示す。`complete`でも記録のない項目の判定は`unknown`となり、理由を`missing`に示す。

## アカウントごとの原価と損益分岐点を調べる

管理者の `costs_read` に次のように指定する。`costs.read` と `activity.read` の両方が必要。例は4月の全世界を合算し、月額600円で20%が加入した場合を試算する。料金や契約、モデルの設定は変わらない。

```json
{
  "requestId": "6d7d3917-44af-44b6-a17e-3fd09688ec49",
  "query": {
    "view": "economics",
    "from": "2026-04-01T00:00:00+09:00",
    "to": "2026-05-01T00:00:00+09:00",
    "assumptions": {
      "monthlyPriceYen": 600,
      "paidShare": 0.2,
      "feeRate": 0.043,
      "yenPerUsd": 150,
      "openaiCreditUsd": 200,
      "lunaReplacementRatio": 0.505
    }
  }
}
```

期間は日本時間の0時から、終了日の0時を含まない1〜31日間。特定の世界だけを見るときは `query.worldId` に世界IDを入れる。世界を限定した許可では省略できない。毎回新しい `requestId` で取得する。同じIDを再送すると前回の集計が返る。

- **活動と費用**　`accounts` は期間中に通常手番を完了したアカウント数。月全体を指定するとMAUになる。複数の人物や世界で遊んでも1人と数える。`activeDays` は毎日の人数の合計。外部botの操作を含み、サーバー担当NPCの手番を除く。費用にはNPCも含む。`daily` で日別の人数・手番・呼び出し回数・費用を比較し、`breakdown` で処理・モデル・提供元ごとの費用とトークン数を調べる。
- **集計範囲**　ワーカーが終了した時間帯を新しい順に集計し、遅れて精算された分も更新する。集計前の時間帯は台帳を直接読む。`calculatedNanoUsd` は確定した計算額で、10億で割るとドルになる。未精算は `unsettledCalls`、使用量の欠損は `usageMissingCalls` で確認する。台帳外の支払いは含まない。記録開始前や当日を含む場合は、活動日や費用が欠けるため、確定月同士で比較する。
- **費用の比較**　`withoutCredit` は台帳の計算額を円に換算する。`afterCredit` は対象期間・世界に配分した `openaiCreditUsd` をOpenAIの費用を上限に一度だけ差し引く。複数の世界や期間に同じクレジットを重ねて割り当てない。`atScale` はクレジットを使わず、OpenAIのLuna費用だけに代替モデルとの費用比を掛けた試算。申請数や応答の変化は織り込まない。
- **収支**　期間中の人数に加入率と手数料控除後の月額を掛け、各月の対象日数で日割りした売上が `netRevenueYen`。各試算の `contributionYen` はそこからAPI費用を引いた額。税・サーバー代・人件費などは含まない。`breakEvenSubscribers` は必要な契約数の切り上げ、`breakEvenShare` は切り上げ前の必要加入率（1を超えると全員加入でも不足）。`yenPerAccount`、`yenPerActiveDay`、`yenPerTurn` はそれぞれアカウント・活動人日・手番あたりの円額。分母が0なら `null` を返す。

## 検証

`pnpm test:integration`でscope・対象・失効・編集・履歴・再送を、`pnpm test:auth`で実Hydraの事前登録・PKCE・本人同意・トークン失効を確認する。`pnpm test:recovery`は公開用HTTPS構成で実Hydraのトークンを使い、SDKのMCPクライアントからバックアップの設定・取得・一覧・復元を行う。空の隔離環境へ戻し、Identity・権限・世界・費用・保存済みシーンを確認する。試験では有料モデルを呼ばない。

公式仕様: [MCP認可](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)、[TypeScript SDK v2](https://ts.sdk.modelcontextprotocol.io/v2/)、[Fastify連携](https://ts.sdk.modelcontextprotocol.io/v2/serving/fastify.html)。

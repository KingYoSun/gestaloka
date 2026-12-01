# NPC動作システムのフロー

サーバーが動かすNPCの一手が、起こされてから世界に確定するまでを、全体・起床・実行・判断・確定の5つの図で追う。

## 1. 何が共通なのか

**サーバーが動かすNPCは、担当NPCと出現個体の2種類である。** 担当NPCは `bot_npc` に登録され、担当（`controller`）が `server` の人物で、タスク・記憶帳・行動指針・実行記録を持つ。出現個体はセッションの同席者として現れた個体で、登録もタスクも記憶帳も持たない。担当が `bot` の人物は外部Botが操作し、このフローを通らない。

```mermaid
flowchart LR
    loop["ワーカーの1秒ごとの巡回"] --> tick["tickNpcs"]
    tick --> instantTurn["出現個体の手番"]
    tick --> due["実行予定が来た担当NPC"]
    due --> lanes["セッションごとに分け、同時に2体まで"]
    lanes --> run["担当NPCの一回の実行"]
    instantTurn --> instantModel["world-instant-npc の行動選択"]
    instantModel --> lower
    run --> model["world-server-npc の判断"]
    model --> local{"専用モデルの設定があるか"}
    local -->|ある| where{"接続先があるか"}
    where -->|ある| npcModel["ローカルの専用モデル"]
    where -->|ない| apiModel["モデル名から決まるAPIの専用モデル"]
    apiModel -->|接続失敗・HTTPエラー・受信断・順番待ちの超過| fallback
    local -->|ない| lower["下位モデル"]
    npcModel -->|接続失敗・HTTPエラー・受信断・入力長超過| fallback["切り替え先のモデル"]
    run --> submit["BotPlay.submit で確定"]
    instantTurn --> finish["出現個体の手番の確定"]
```

| 対象             | 担当NPC                                                                    | 出現個体                                                                                     |
| ---------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 動くきっかけ     | 実行予定（`bot_npc.work_due`）が来たとき                                   | セッションの手番が自分に回ったとき                                                           |
| 動ける場面       | 外部の同席者がいる手番、時間差の受領、実行可能なタスクがあるときの単独作業 | 出現した場所の同席者が一巡するごと。同席者からの品の受け渡しは、手番を待たずに受領を判断する |
| 手番をまたぐ記録 | タスク、記憶帳、行動指針、実行記録、確認依頼                               | セッションの同席者情報と履歴                                                                 |
| 確定の経路       | 通常のプレイ操作と同じ `BotPlay.submit`                                    | 専用の `#finishInstantTurn`                                                                  |
| 判断の呼び出し名 | `world-server-npc`                                                         | 行動選択は `world-instant-npc`、受領判断は `world-server-npc`                                |

この2種類で共通しているのは、**ワーカーの同じ巡回から起動し、モデルに一手を選ばせること**である。入力の組み立て、選べる操作、確定の手順、行動選択の呼び出し名は別になっている。[巡回](../apps/worker/src/play-loop.ts#L67)・[tickNpcs](../packages/server/src/runtime/bot-play.ts#L2500)・[モデルの振り分け](../packages/server/src/llm/client.ts#L829)

巡回は、実行予定が来た担当NPCを進行中のセッションごとに分ける。同じセッションの担当NPCは順に実行し、セッションの異なる担当NPCは同時に2体まで実行する。セッションにいない担当NPCは1体ずつ別の組として扱う。出現個体の手番は、これまでどおり担当NPCの前に1体ずつ処理する。判断の背景は [ADR-101](adr/ADR-101-parallel-npc-decisions.md) にある。[組分けと同時実行](../packages/server/src/runtime/bot-play.ts#L2548)

モデルの振り分けは呼び出し名だけで決まる。`LLM_NPC_MODEL` があれば `world-server-npc` の呼び出し（担当NPCの判断と出現個体の受領判断）はすべて専用モデルへ送り、人物ごとの指定はない。出現個体の行動選択（`world-instant-npc`）は専用モデルへ送らず、下位モデルで選ぶ。思考なしの専用モデルは履歴にある自分の行動を写し、同席者の新しい発言に応じなかったためである（[ADR-104](adr/ADR-104-instant-npc-action-model.md)）。専用モデルは、接続先（`LLM_NPC_BASE_URL`）があればそのサーバーへ、なければ切り替え先と同じくモデル名から決まるプロバイダーのAPIへ送る。APIの専用モデルも、接続失敗・HTTPエラー・受信断のときは切り替え先へ送る。切り替え先（`LLM_NPC_FALLBACK_MODEL`）へ送るのは、専用モデルへの接続失敗、HTTPエラー、受信断、入力長超過のときだけで、同じ判断には一度だけ使う。切り替え先のプロバイダーはモデル名から決まり（料金を登録したモデルはその登録、それ以外は `claude-`・`gpt-` などの接頭辞）、そのプロバイダーのAPIキーで直接送る。推論も出力上限に含まれるので、切り替え先の出力上限は4,096トークンとする。[切り替え先の設定](../packages/server/src/llm/client.ts#L1045)専用モデルの失敗は0で精算して保存するので、同じ要求の再送でも切り替え先の結果を返す。担当NPCの判断は、順番待ちでも切り替える。同時に処理する担当NPCの数には上限があるので、実行予定から実行までの秒数が `LLM_NPC_MAX_WAIT_SECONDS` を超えた人物の判断は、専用モデルを待たずに切り替え先へ送る。未設定なら待つ。一度も動いていない人物と出現個体の手番は、待ちに数えない。[順番待ちの計測](../packages/server/src/runtime/bot-play.ts#L2576)・[順番待ちでの切り替え](../packages/server/src/llm/client.ts#L832)NPCの再依頼判定（`world-npc-recheck-request`）と発言の比較（`world-npc-history`）も別の呼び出し名で、専用モデルを使わない。[切り替え](../packages/server/src/llm/client.ts#L896)・[専用モデルの設定](../packages/server/src/llm/client.ts#L1019)・[失敗の判定](../packages/server/src/llm/client.ts#L1401)

## 2. 担当NPCが起こされるまで

```mermaid
flowchart TD
    turn["手番の交代・同席者の出入り"] --> wake["実行予定を今にする"]
    application["本人宛ての受領依頼"] --> wake
    assigned["担当の切り替え・行動指針の改訂"] --> wake
    operator["運営のタスク登録・回答"] --> wake
    receipt["受領の結果・品の到着"] --> ready["待機中のタスクを実行可能にする"]
    met["待つ相手との同席"] --> ready
    ready --> wake
    time["タスクの指定時刻"] --> release["実行権を返すときに次の予定へ入れる"]
    wake --> due["巡回が期限の来た人物を最大32人読む"]
    release --> due
    due --> claim["5分の実行権を取る"]
```

起こす処理は出来事を保存するトランザクションで `bot_npc.work_due` を早めるだけである。同じ人物に通知が重なっても、次の一回の実行にまとまる。実行権（`work_claim`・`work_until`）を取った実行が5分以内に返さなければ、次の巡回が同じ人物を取り直す。[起床](../packages/server/src/runtime/npc-orchestrator.ts#L242)・[期限の来た人物](../packages/server/src/runtime/npc-orchestrator.ts#L252)・[実行権](../packages/server/src/runtime/npc-orchestrator.ts#L263)

| きっかけ                     | 起こす対象と、同時に変わるタスク                                                                                                                                                                                                                                             |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 手番の交代・同席者の出入り   | 手番の合図を送る相手のうち、担当NPCを起こす。[合図](../packages/server/src/runtime/bot-play.ts#L872)                                                                                                                                                                         |
| 本人宛ての受領依頼           | 依頼の宛先を起こす。[受領依頼](../packages/server/src/runtime/play-applications.ts#L234)                                                                                                                                                                                     |
| 受領の結果                   | その依頼の受領を待つタスクを実行可能にして、持ち主を起こす。注文の受領なら注文の記録に結果を書き、現物が渡っていれば完了にする。[手番内の受領](../packages/server/src/runtime/bot-play.ts#L6266)・[時間差の受領](../packages/server/src/runtime/play-applications.ts#L296)   |
| 品の到着                     | 到着を待つタスクを実行可能にして、注文の記録に用意の結果を書く。[到着](../packages/server/src/runtime/bot-play.ts#L7106)                                                                                                                                                     |
| 待つ相手との同席             | 同席が変わったセッションで、接触を待つタスクのうち相手が同席しているものを実行可能にする。セッションの `wakeRevision` も進む。[同席の反映](../packages/server/src/runtime/bot-play.ts#L5052)・[再開](../packages/server/src/runtime/npc-orchestrator.ts#L400)                |
| 運営のタスク登録・回答       | 登録・進行したタスクの持ち主を起こす。相談に回答すると、その相談を待つ元のタスクが実行可能になる。[運営の操作](../packages/server/src/runtime/npc-orchestrator.ts#L548)                                                                                                      |
| 担当の切り替え・指針の改訂   | 担当を `server` にした人物と、行動指針を改訂した人物を起こす。[担当](../packages/server/src/http/operations.ts#L1176)・[指針](../packages/server/src/runtime/npc-orchestrator.ts#L784)                                                                                       |
| タスクの確定・単独作業の待機 | タスクの変更を確定した人物と、再送を断られて単独作業のタスクが待機に移った人物を起こす。[確定後](../packages/server/src/runtime/npc-orchestrator.ts#L1173)・[待機](../packages/server/src/runtime/npc-orchestrator.ts#L1260)                                                 |
| タスクの指定時刻             | 実行権を返すとき、本人のタスクの最も早い指定時刻を次の実行予定に入れる。実行の冒頭で、時刻の来たタスクを実行可能にする。[実行権の返却](../packages/server/src/runtime/npc-orchestrator.ts#L275)・[時刻の来たタスク](../packages/server/src/runtime/npc-orchestrator.ts#L309) |
| 実行の失敗・停止             | 実行が例外で終わったとき、または配備の受付停止中に終わったときは、実行予定を今に戻して次の巡回でやり直す。[巡回側の扱い](../packages/server/src/runtime/bot-play.ts#L2568)                                                                                                   |

## 3. 担当NPCの一回の実行

```mermaid
flowchart TD
    start["実行権を取った人物"] --> saved{"保存済みで未確定の操作があるか"}
    saved -->|ある| resend["同じ操作を再送して終了"]
    saved -->|ない| receipt{"時間差の受領依頼があるか"}
    receipt -->|ある| accept["承認か却下を判断して確定"]
    accept -->|確定した| stop["終了"]
    accept -->|拒否された| session
    receipt -->|ない| session{"セッションに参加しているか"}
    session -->|いない・実行可能なタスクなし| stop
    session -->|いない・実行可能なタスクあり| open["start で単独のセッションを開く"]
    session -->|いる| alone{"外部の同席者がいるか"}
    alone -->|いない・単独作業のセッションで用件が尽きた| close["finish で閉じる"]
    alone -->|いない・実行可能なタスクあり| errand["単独で用件を進める手番"]
    alone -->|いない・ほかの担当NPCだけ| stop
    alone -->|いる| myturn{"本人の手番か"}
    errand --> myturn
    myturn -->|いいえ| stop
    myturn -->|はい| news{"前回の手番から届いたものか、進める用件があるか"}
    news -->|ない| pass["判断を求めずに手番を渡す"]
    news -->|ある| decide["判断して確定"]
```

1. **保存済みの操作を先に片付ける。** 要求IDと操作は送信前に実行記録（`npc_task_step`）へ保存する。未確定の記録が残っていれば、判断をやり直さずに同じ操作を再送する。担当・行動指針・手番が変わって受け付けられなければ記録を破棄して通常の実行に進み、それ以外の拒否なら、単独作業のタスクを登録された相手との接触待ちにし、相手がいなければ手動待ちにして終える。[再送](../packages/server/src/runtime/bot-play.ts#L2656)・[保存](../packages/server/src/runtime/npc-orchestrator.ts#L839)
2. **時間差の受領は手番によらず判断する。** 受領判断中でなければ、本人宛ての期限内の依頼を1件読み、申請文、本人の説明、行動指針、送り主に関わる記憶から承認か却下を選ぶ。確定が拒否された場合は、同じ実行で本人の手番の処理に進む。[受領](../packages/server/src/runtime/bot-play.ts#L2692)
3. **単独かどうかを決める。** 出現個体を除く同席者がいなければ単独とする。同席者が全員サーバー担当NPCのときは、単独でも外部の同席者ありでもないので、何もせず終える。[同席者の判定](../packages/server/src/runtime/bot-play.ts#L2765)
4. **単独作業のセッションを開閉する。** セッションに参加しておらず実行可能なタスクがあれば `start` で開く。単独作業のセッションで実行可能なタスクが尽き、受領判断中でもなければ `finish` で閉じる。どちらも判断を求めない。[開閉](../packages/server/src/runtime/bot-play.ts#L2791)
5. **本人の手番でだけ判断する。** 外部の同席者がいる手番か、単独で実行可能なタスクがある手番で、手番が本人に回っているときに判断へ進む。要求IDは本人の最新の実行記録から作るので、どの操作が確定しても次の判断は別の要求になる。[手番の確認](../packages/server/src/runtime/bot-play.ts#L2820)
6. **判断を求めずに確定する場合がある。** 読んだ実行記録が1手番の操作回数の上限に達し、すべて今の手番のものなら手番を渡す。単独作業で注文の品が用意済みなら、注文主との接触を待つ進捗を添えて `finish` する。手番の最初の実行で、前回の手番の後に発言・結果・コメント・同席者の増減が本人に届いておらず、実行可能なタスクも報告中の確認もなく、報告済みの確認の見える範囲も変わっていなければ、モデルを呼ばずに手番を渡す。本人の前回の手番が発言だったかどうかは問わない。[届いたものの確認](../packages/server/src/runtime/bot-play.ts#L3036)[上限と引き渡し待ち](../packages/server/src/runtime/bot-play.ts#L2791)

## 4. 判断の入力と選べる操作

```mermaid
flowchart TD
    kind{"手番の種類"} -->|外部の同席者がいる| normal["通常の手番"]
    kind -->|単独で実行可能なタスクあり| errand["単独で用件を進める手番"]
    kind -->|受領判断中| receiving["受領の返答と一度のコメント"]
    normal --> order{"相手が直近の注文主で発言があるか"}
    order -->|ある| reply["注文への返答を先に選ばせる"]
    reply -->|返答用の操作を選んだ| chosen["選んだ操作"]
    reply -->|ほかの行動| choice["一手の選択"]
    order -->|ない| choice
    errand --> choice
    receiving --> choice
    choice -->|記憶の照会を返した| recall["照会結果を添えて選び直す"]
    choice -->|品の続きを読む| item["読んだ本文を添えて選び直す"]
    recall --> chosen
    item --> chosen
    choice --> chosen
```

| 入力の項目                             | 取り方                                                                                                                         | 条件によって変わるところ                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 本人と周囲（`self`・`nearby`）         | 通常の本人検索と周囲の検索の結果。手持ちの品には読める本文を付ける。                                                           | 本文が長い品は切り詰め、`read_item_text` で続きを読める。[検索](../packages/server/src/runtime/bot-play.ts#L2880)                                                                                                                                                                                                                                                                                           |
| 世界の前提（`premise`）                | 世界の作成時の設定文。探索の判定に渡すものと同じで、本人がその土地の常識として知っていることとして読む。                       | 手番・場面によらず同じ。周囲の `nearby.routes` は今いる場所から行き来を確かめられる場所で、ほかの場所や道は前提・見聞から知っていることと確かめていない推測を分けて扱う（#783）。[入力](../packages/server/src/runtime/bot-play.ts#L3297)                                                                                                                                                                   |
| 履歴（`history`・`sinceLastTurn`）     | 本人に届いたシーンの履歴と、前回の公開行動より後に届いた発言・結果・参加者の増減。                                             | 同じ話者の同じ内容の発言は、発言の比較で `repeatOf` に置き換える。比較結果は `bot_npc.memory` に保存して再利用する。[比較](../packages/server/src/runtime/npc-history.ts#L20)                                                                                                                                                                                                                               |
| 実行記録（`recentWork`）               | 本人が確定した最近の操作と結果を、手番をまたいで1手番の操作回数の上限と同じ件数だけ渡す。                                      | 結果は場面の長さによらない大きさに絞る。今の手番で済ませた操作に `thisTurn` を付ける。[実行記録](../packages/server/src/runtime/bot-play.ts#L3325)・[読み取り](../packages/server/src/runtime/npc-orchestrator.ts#L821)                                                                                                                                                                                     |
| タスク（`tasks`）                      | 実行可能なタスクの先頭1件を `selected` に、ほかの実行可能・待機中のタスクを8件まで `items` に入れる。                          | 単独で用件を進める手番では `selected` がこの手番で進める用件になる。[タスクの文脈](../packages/server/src/runtime/npc-orchestrator.ts#L327)                                                                                                                                                                                                                                                                 |
| 行動指針（`guidelines`）               | 実行権を取ったときに読んだ指針と版。                                                                                           | 確定までに版が変わると、その判断は確定できない。                                                                                                                                                                                                                                                                                                                                                            |
| 記憶帳（`privateMemory`）              | 本人、同席者、いる場所、選ばれたタスクとその相手に結び付く項目を8件まで。                                                      | NPCが `{recall:…}` を返すと、照会した項目を添えて選び直させる。[記憶の読み取り](../packages/server/src/runtime/npc-orchestrator.ts#L672)                                                                                                                                                                                                                                                                    |
| 注文（`orders`・`customerStatements`） | 同席する相手ごとの直近の注文と、今回届いた相手の発言の参照番号。                                                               | 以前の品は相手と品名で索引から引く。[注文の読み取り](../packages/server/src/runtime/npc-orchestrator.ts#L339)                                                                                                                                                                                                                                                                                               |
| 確認依頼（`task`・`completedWork`）    | 相手のために引き受けた確認（`bot_npc.memory` の `pending`）と、報告済みの確認（`completed`）。相手が同席しているときだけ渡す。 | 確認を終えた直後は、読んだ資料を添えて報告を選ばせる。報告後に見える範囲が変わったか、相手が再依頼したときに再確認を選べる。変化（`changes`）には変わった項目だけを入れ、一覧は資料自体が一覧でも削除・追加した項目だけを渡す。本人が場面の履歴で見た確定による項目は変化に数えない。[確認依頼](../packages/server/src/runtime/bot-play.ts#L3007)・[比較](../packages/server/src/runtime/bot-play.ts#L2408) |
| 売買・メモ                             | 未決の申し出、成立済みの交換、本人が参加しているメモ。                                                                         | メモは新しい順に1手番の字数の上限まで。[メモ](../packages/server/src/runtime/bot-play.ts#L3595)                                                                                                                                                                                                                                                                                                             |

会話の目的（目的の文、残り手番数、期限切れの目的）は入力に入れず、応答からも読まない。手番をまたいで続く用件はタスクで、場面ごとの優先は行動指針で表す。

| 操作                              | 選べる条件                                                     | 確定する内容                                                                                                                                       |
| --------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `communicate`                     | 報告中の確認がなく、単独で用件を進める手番でもない             | 発言または身振り。相手を指定して手番を回せる。                                                                                                     |
| `pass_turn`                       | 受領判断中でない                                               | 手番を渡す。                                                                                                                                       |
| `inspect_and_reply`               | 同席者がいて、報告中の確認がない                               | 記録の主体・メモ・履歴を検索し、結果を確認依頼として保存する。本人と周囲は入力にあるので選べない。[ADR-107](adr/ADR-107-npc-inspection-targets.md) |
| `report_and_pass`                 | 報告中の確認がある                                             | 確認結果を相手に伝えて手番を渡す。相手の履歴に載ると確認依頼を閉じる。                                                                             |
| `recheck_for_recipient`           | 報告済みの確認があり、見える範囲が変わったか、相手が再依頼した | 同じ相手のために最新の結果を調べる。                                                                                                               |
| `accept_order`                    | 今回届いた相手の発言がある                                     | 受諾の返答と注文のタスクを同じ確定で保存する。                                                                                                     |
| `quote_order`                     | 今回届いた相手の発言がある                                     | 記録にない品を注文として引き受けられる条件（値段、届く目安）を発言で示す。注文は記帳しない。                                                       |
| `craft_order`                     | 選ばれたタスクが実行可能な注文で、品が未用意                   | 保管先から材料を取り出すか、製作・仕入れを物品生成として申請する。                                                                                 |
| `handoff_order`                   | 用意できた現物を持ち、注文主が同席                             | 現物を差し出し、受領判断を求める。                                                                                                                 |
| `report_order`                    | 同席する相手の注文がある                                       | 注文の確定記録から返答を組み立てる。                                                                                                               |
| `offer_exchange`・`oppose_person` | 同席者がいる                                                   | 会話で合意した交換の申し出、または対抗行動の申請。                                                                                                 |
| `read_item_text`                  | 切り詰めた本文を持つ品がある                                   | 世界は変えず、続きを読んで選び直す。                                                                                                               |
| `world_command`                   | 常に選べる                                                     | プレイ操作を直接指定する。受領判断中は受領の返答と一度のコメントだけ。                                                                             |

操作の一覧とモデルへ示す引数の形、応答の読み取りは同じ表から作る。どの操作もプレイ操作の形に直し、通常の検証を通す。[操作の表](../packages/server/src/runtime/npc-work.ts#L201)・[応答の読み取り](../packages/server/src/runtime/bot-play.ts#L3169)

**モデルへ示す定義は、検証に使う定義より小さい。** `commandSchema`・`workSchema`・操作の引数・出現個体の選択肢からは、UUIDや日時の書式を表す正規表現を外し、書式の名前だけを残す。`commandSchema` からはサーバーが設定する `requestId` も外す。応答は元の定義で検証するので、受け付ける形は変わらない。`commandSchema` には、その手番で必ず断られる操作を載せない。受領判断中は受領の返答と一度のコメントだけ、出現個体が同席していなければ `npc-action` なし、単独で用件を進める手番は `say` なし、コメント済みの手番は `comment` なし、出現個体を除く同席者がいなければ `offer-exchange` なしとする。[示す定義](../packages/server/src/runtime/npc-work.ts#L18)・[コマンドの絞り込み](../packages/server/src/runtime/bot-play.ts#L2956)

**単独で用件を進める手番は判断を絞る。** `communicate` は選べない。確定できるのは、選ばれたタスクの進捗（続行、待機、完了、取消、運営への相談、子タスクの作成）を `work.task` に添えた操作だけである。進捗のない応答、選ばれていないタスクを進める応答、条件のない待機、手番を渡すだけの続行は、読み取りの誤りとして選び直させる。[進捗の検査](../packages/server/src/runtime/bot-play.ts#L3204)

**失敗したときは追加の判断をせずに手番を渡す。** 呼び出し回数の上限に達したとき、確定を断られたときは、受領判断中なら却下、それ以外は `end-turn` を確定する。担当・指針・手番の変化による拒否と判断の失敗は、同じ手番で3回続くまで次の巡回で選び直す。3回目で手番を渡す。ゲームの規則で断られた操作に添えた進捗が選ばれたタスクを相手か時刻で待つものなら、同じ進捗を `end-turn` に添えて確定する。単独作業で選ばれたタスクの進捗が確定しなかったときは、そのタスクを登録された相手との接触待ちにし、相手がいなければ手動待ちにする。[失敗時の扱い](../packages/server/src/runtime/bot-play.ts#L3529)

入力のJSONは、手番ごとに変わらない項目（記帳の形 `workSchema`、記帳の決まり `workRules`、コマンドの形 `commandSchema`、世界の前提 `premise`）を先頭に置く。モデル側が入力の先頭を使い回せるようにするためである。[項目の並び](../packages/server/src/runtime/bot-play.ts#L3295)

応答が選んだコマンドの形に合わないときは、応答の中の場所（`args.action` からの経路）と項目を添えて出し直させる。選択肢のどれにも合わない入れ子の操作は、種別の合う選択肢の指摘に置き換え、どの種別にも合わなければ選べる種別を並べる。出現個体の選択にも同じ指摘を付ける。[場所の付け方](../packages/server/src/runtime/npc-work.ts#L714)・[選択の検証](../packages/server/src/runtime/bot-play.ts#L3194)・[出現個体の選択の検証](../packages/server/src/runtime/bot-play.ts#L295)

## 5. 確定と記帳

```mermaid
flowchart TD
    chosen["選んだ操作と記帳"] --> step["実行記録に要求IDと操作を保存"]
    step --> submit["BotPlay.submit"]
    submit --> check{"手番・同席の版・担当・実行権・指針の版・タスクの版が判断時と同じか"}
    check -->|違う| reject["拒否して実行記録を破棄"]
    check -->|同じ| rules["通常のプレイ操作として検証・確定"]
    rules --> book["同じトランザクションでタスク・記憶帳・注文の記録を更新"]
    book --> outcome["実行記録に結果を書く"]
    outcome --> events["待機条件に応じて次の出来事を待つ"]
```

- 推論中はDBトランザクションを持たない。確定時に、判断した手番、同席が変わった回数（`wakeRevision`）、担当の割り当て、実行権、行動指針の版、選んだタスクの版を照合する。合わなければ `NPC_CHOICE_EXPIRED`・`NPC_CONTROLLER_CHANGED`・`NPC_WORK_CHANGED` で拒否する。[手番と版の照合](../packages/server/src/runtime/bot-play.ts#L16852)・[担当・指針・タスクの照合](../packages/server/src/runtime/npc-orchestrator.ts#L906)
- 所持、移動、SP、承認の制約は、プレイヤーの操作と同じ検証で確かめる。NPC専用の確定経路はない。
- 手番を終えるとき、欲求を定義した世界では本人の欲求のカウンタを進める。発生していない欲求は1減らして世界のダイスを振り、当たれば欲求の状態を本人に残す。発生中の欲求は動かさず、状態が終わった欲求と、品の消費で満たした欲求は最大値に戻す。手番数つきの状態は1減らし、尽きたら終える。離席や無操作で飛ばされた手番では進めない。召喚石で現れた個体は欲求のカウンタを持たず、手番数つきの状態だけを進める。発生した状態と終わった状態は、手番の記録の `stateChanges` と本文に載り、同席者の履歴に届く。発生した状態と残りは、次の手番の本人検索（`self` の `states` と `needs`）で判断の入力に入る。状態の関係には解除される条件（`release`）が付き、本人検索の結果に含まれる。[手番の終わり](../packages/server/src/runtime/bot-play.ts#L5508)・[カウンタの処理](../packages/server/src/runtime/needs.ts#L201)・[本人検索への追加](../packages/server/src/runtime/bot-play.ts#L8609)
- 手に持つ品を `consume` で消費すると、品の効果を同じ確定に加える。プレイヤーの操作と同じ処理である。[消費の効果](../packages/server/src/runtime/bot-play.ts#L13673)
- タスクの変更は操作の確定と同じトランザクションで保存する。待機には条件（受領、到着、接触、相談、子タスク、時刻、手動）が付き、該当する出来事が図2の経路でタスクを実行可能に戻す。手動の待機には戻す出来事がないので、NPCが注文のタスクに手動の待機を添えたときは、注文主との接触待ちに置き換える。待つ相手が操作の後に同席していれば、待たずに実行可能のまま続ける。完了の記帳は、品物を渡す用件なら現物が受取人へ移った記録で裏付ける。裏付けがなければ完了にせず、手動待ちにする。単独作業で続行を記帳した操作が失敗したか、手番を渡しただけのときは、タスクに登録された相手との接触待ちにし、相手がいなければ手動待ちにする。[記帳](../packages/server/src/runtime/npc-orchestrator.ts#L968)・[完了の裏付け](../packages/server/src/runtime/npc-orchestrator.ts#L1176)
- 記憶帳への記帳（`work.remember`）は、観測・伝聞なら本人に届いた記録のIDを要求する。記憶帳の記述は本人の認識として扱い、共有グラフの出来事や関係は通常の確定で保存する。[情報源の確認](../packages/server/src/runtime/npc-orchestrator.ts#L949)
- 運営への相談は相談のタスクを作り、元のタスクを相談待ちにする。ワーカーに通知先が設定されていれば、未回答の相談IDと世界IDを通知する。[相談の通知](../packages/server/src/runtime/npc-orchestrator.ts#L1225)

## 6. 出現個体の手番

出現個体は、通常の同席者の順が先頭へ戻るごとに、同席者の人数までを前回の続きから順に動く。巡回は、手番が出現個体に回っていて、受領判断中でも待機中でもないセッションを読み、個体ごとに一手を選ばせる。[手番の順](../packages/server/src/runtime/bot-play.ts#L5388)・[巡回](../packages/server/src/runtime/bot-play.ts#L2526)

入力は個体の名前・説明・数、持ち物と状態（出現時の設定がない個体にも入り、持ち物は空になる。説明に書かれただけの品は持ち物として扱わない。発言で登場した個体は、出現の判定でGMが決めた持ち物を出現時の設定として持つ。[ADR-106](adr/ADR-106-spoken-appearance-belongings.md)）、受領できる交換、未決の申し出、同席者から自分への交換の申し出、その場にある対象ごとに選んだ状態、同席するほかの個体、本人に届いた履歴である。選べるのは行動文と外界への作用、立ち去り、会話で合意した交換の申し出、同席者の品の買い取り、自分への申し出の受領、手番を終えることである。欲求を定義した世界では、手持ちの品の消費も選べる。品の呼称が手持ちと一致すれば、行動と同じ確定で品を1つ減らし、品が満たす欲求の状態を終える。品の効果が未定義なら、`world-item-use` が一度だけ決めて品に残す。手番数で終わる状態は個体に付けない。[消費の選択](../packages/server/src/runtime/bot-play.ts#L319)・[消費の確定](../packages/server/src/runtime/bot-play.ts#L4920) 状態に解除される条件が付いていれば、本文の後に条件を添えて個体に渡す。作用の成否はサーバーが判定する。判断や確定ができなかったときは、エラーを記録して手番を終える。[入力と選択](../packages/server/src/runtime/bot-play.ts#L4684)・[確定](../packages/server/src/runtime/bot-play.ts#L4810)・[失敗時](../packages/server/src/runtime/bot-play.ts#L4481)

買い取りは、個体の手持ちの品を払い、同席者の手持ちの品を受け取る交換の申し出として保存する。払う品の呼称が個体の手持ちにあり、個数が足りるときだけ申し出になる。個体や売り手が同じ呼称の品を別々に持っているときは、そのうちの一つを対象にする。売り手が `exchange` で受領すると、品と払う品が入れ替わる。

個体どうしも、申し出と買い取りの相手に選べる。相手の個体は自分の手番の入力で申し出を読み、`exchange` を選ぶと、申し出の条件どおりの手持ちで受領する。系列の代価は同じ呼称の手持ちから出す。担当NPCが会話の交換を申し出る相手は、これまでどおり人物に限る。相手の指定を誤ったときと、受領できなかったときは、案内を個体の発言として記録する。[ADR-108](adr/ADR-108-instant-npc-mutual-trades.md)[買い取りの申し出](../packages/server/src/runtime/bot-play.ts#L7772)・[受領](../packages/server/src/runtime/play-applications.ts#L564)

個体が同席者に加わるとき、世界が定義した欲求ごとに世界のダイスを一度振り、出目が個体用の上限以下なら欲求の状態を個体に付ける。出現時の設定がない個体には、このとき存在ノードを作る。確定に失敗しても個体は現れる。召喚石で現れた個体も、召喚の確定で同じ抽選を受ける。[出現時の抽選](../packages/server/src/runtime/bot-play.ts#L3782)

### 出現個体の受領判断

```mermaid
flowchart TD
    apply["同席者の申請"] --> only{"操作が move だけで、期限付きでないか"}
    only -->|いいえ| refuse["個体を受領者にしない"]
    only -->|はい| profile{"相手の個体が出現時の設定を持つか"}
    profile -->|いいえ| refuse
    profile -->|はい| wait["受領判断待ち"]
    wait --> tick["巡回が個体の判断待ちを読む"]
    tick --> model["world-server-npc が承認か却下を選ぶ"]
    model -->|承認| commit["既存の受領の確定"]
    model -->|却下・判断できない| reject["却下"]
    commit -->|前提の変化・確定の拒否| reject
```

持ち物を持つ個体は、同席者からの品の受け渡しの受領者になる。対象は操作が `move` だけの申請で、期限付きの申請と、出現時の設定を持たない個体は対象にしない。巡回は、受領の判断者が出現個体になっているセッションを読み、個体の手番を待たずに判断を1回求める。入力は個体の名前・説明・数、持ち物と状態、申請者・申請文・動く品、本人に届いた履歴である。承認は既存の受領と同じ手順で確定し、品と代価が同時に移る。判断を返せなかったとき、申請時の前提が変わっていたとき、確定を断られたときは却下にする。[受領者の判定](../packages/server/src/runtime/bot-play.ts#L12797)・[巡回](../packages/server/src/runtime/bot-play.ts#L2526)・[判断と確定](../packages/server/src/runtime/bot-play.ts#L4488)

## 7. 動作が変わったときの照合先

NPCの一手が期待と違うときは、起床、実行の分岐、判断の入力、応答、確定の順に照合すると、どこで差が生じたかを区別できる。

| 観測点             | 読む記録                                                                                                                                                                               |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 起床               | `bot_npc` の `work_due`・`work_claim`・`work_until`、`npc_task` の `state`・`wait`・`next_at`・`evidence`                                                                              |
| 判断の入力と応答   | `llm_call` のうち `request->>'role'` が `world-server-npc` の行。出現個体の行動選択は `world-instant-npc` の行。専用モデルの失敗は `response->>'rejection'` が `local-npc-unavailable` |
| 選んだ操作と結果   | `npc_task_step` の `input`・`choice`・`result`・`outcome`・`turn`                                                                                                                      |
| 手番をまたぐ記録   | `npc_task`、`npc_memory`、`bot_npc` の `guidelines`・`guidelines_version`・`memory`                                                                                                    |
| 同席者に届いた内容 | `bot_chat` と `bot_session`                                                                                                                                                            |

設計の判断と受入条件は [ADR-098](adr/ADR-098-npc-task-orchestration.md) にある。実行経路は[結合試験](../tests/integration/bot-play.test.ts)、モデルの振り分けは[モデル呼び出しの試験](../tests/integration/llm.test.ts)で確かめる。

# v10の基礎法則の候補と、v9の共有グラフが守る範囲

[#1424](https://github.com/KingYoSun/gestaloka/issues/1424) の調査。基点は [v9の `4abe47da25ef3e5080027fce3af2c73a7a047584`](https://github.com/KingYoSun/gestaloka/tree/4abe47da25ef3e5080027fce3af2c73a7a047584)。[製品の受入条件C](../product-acceptance.md#条件)に従い、判定や受領の手続きを経た変更だけを確定する。対象・数量・所在が記録と一致し、適用が一度で済む仕組みを調べた。

**拡張の検証では、許可された操作からどんな差分を作るかに着目した。** 例えば「相手に2個渡す」と合意したら、渡し手の束を2個減らし、受け手の既存の束に2個足すことがある。保存した差分が途中で書き換わっていないと確認できても、最初に作った差分の数量が合意どおりかは別に確かめる必要がある。

ここではv9のコードと既存試験の記述を照合した。本番の成立例・報告との照合や、Leanで証明する範囲の決定に先立つ候補を示す。以下の反例は架空の例で、v9で起きた不具合を示すものではない。

## v9で何をいつ確かめるか

| 判定に必要な情報 | 既存の検査と限界                                                                                                                                                                                                                                                                     | 関連する試験                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| 保存する値と差分 | [型][type]は存在・記述・出来事・条件を区別する。物品の個数を指定するなら正の安全整数を使う。[期間][period]の終点は始点と同じでもよい。1回の[差分][change]では、ノードの作成と改訂を合わせて同じIDは1回まで。関係の作成と終了も同じ。                                                 | [物品の個数][split]                                                              |
| 世界と同一性     | [Neo4jの制約][keys]は世界ごとにノードID、確定ID、ノードの改訂版などを一意にする。関係IDには種類ごとの索引がある。[確定処理][versions]が新規ノードと新規関係について該当する版が0か確かめる。ノードと関係は別々に扱う。                                                               | [存在しなかったノードの追加][missing-node]                                       |
| ある時点の接続   | [関係の役割][edge]と[両端の種類][connection]を検査する。`effect` は存在への作用、`happen` は存在から出来事への接続、`see` は存在からの観測。`status` と `interpret` は対象を指すときに主体から内容への接続も要る。解釈の成立期間は対象への接続で覆う。                               | [作用の連鎖][effects]、[解釈の期間][binding]、[不正な接続][bad-edge]             |
| 現在の所持と所在 | 役割なしの `has` は存在へ向けば所持、記述へ向けば記録などを持つことを表す。`use` は保管先の利用登録。[所持を加える処理][holder]は終了時点のない所持関係が同じ物品に複数できると拒む。[所在の計画][locate]は前の所在と参照を閉じ、直接の滞在先と周囲の場所を区別する。                | [所持と解釈][independent]、[預けた品の所持者][warehouse]、[所在の更新][location] |
| 変更前後と履歴   | [改訂][revision]は同一IDと種別を保ち、現在の記録が始まるより前にさかのぼる変更を拒む。[旧版の保存][prior]では以前の内容と有効期間を残す。[関係の終了][end]は開始時点を含み終了時点を含まない期間に限る。[観測][observe]は確定した時点までの範囲と出典を区別する。                    | [過去の本文][history]、[期間の改訂][event]、[観測範囲][seen]                     |
| 判断に使った版   | [読み取り][read]は関係集合も依存先に含める。[確定処理][versions]は更新対象と依存先のキーを順にロックして版を照合する。空だった集合への追加も検出する。照合できるのは依存先として記録した範囲に限る。                                                                                 | [空の集合][empty-set]、[局所的な並行確定][parallel]                              |
| 確定と再送       | [実行世代と確定記録][replay]を確認する。同じ確定IDで保存済みの要求とハッシュが合えば前の結果を返し、異なる内容なら拒む。未確定なら古い実行世代や取消済みの試行を拒む。[差分と確定記録][receipt]は同じNeo4jトランザクションで保存する。PostgreSQL側の申請処理との連携は別に検査する。 | [同時再送と復旧][retry]、[最後の一品の競合と再起動][last]                        |

## 許可から確定までの対応

[直接の差分の照合][scope]では成立時点を0にそろえた `Change` を[ハッシュ化][hash]する。[時点をそろえる処理][time]は関係の持続時間を保つ。出来事は始点だけを移す。呼び出し側がいつ、何をもとにハッシュを作ったかで、照合できる範囲が変わる。

| 経路                          | 先に決めた内容                                                                                   | 確定時に組み直す内容                                                                                                                                                                                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [同席中の受領][same]          | 保存した直接の差分と、記録がある場合は移動の操作も照合する。                                     | 受領者ごとに決められる申請では辞退した人の分を除く。並行移動は残る人を分ける。[同行や経験の記録][follow]を足す場合も確定直前の差分を照合する。                                                                                                             |
| [時間差の受領][deferred]      | 受領者を確かめ、全員の承認を待つ。保存した差分と、記録がある場合は受け渡し操作のハッシュも使う。 | 受け渡しや交換は承認時の状態から再計画し、新しい差分で照合する。[旧形式][past]で `directScope` がなければ保存した差分から値を作るため、保存前との一致を独立には検査できない。                                                                              |
| [物品の取り分け][take]        | [移動][move]では物品のID、移動元と移動先、数量を指定する。複数個ある品で数量を省くと拒む。       | [受取先の状態][parts]に応じて既存の束へ足すか、新しい束を作るか、元の品を移す。[消費][consume]でも空容器などを残せる。元のノードの個数だけを読んでも、現在の所持数は分からない。                                                                           |
| [条件付きの予約][reservation] | 段ごとの成果、要件、前提を保存する。操作を保存する場合はそのハッシュも残す。                     | [条件が成立したとき][triggers]に印を付け、[巡回][patrol]で期日や要件、前提を確かめる。成果と材料の消費を合わせる経路がある。[操作だけで届ける経路][delivery]では保存したハッシュがあれば操作を照合する。すべての予約で同じ直接差分を照合するわけではない。 |

[条件式の評価][conditions]では所在不明と退場済みを分ける。条件が不明なら否定しても不明のまま。継続条件のある状態を新しく作るには条件が真である必要がある。既に有効な状態は条件が不明になっただけでは終わらない。

取り分けでは[受取先の束を選ぶ処理][stack]が、持ち主、呼称、系列、1枠あたりの数量、召喚先、使用時の作用を照合する。元の品をすべて移して所持を終えても、過去のノードが消えるわけではない。残量を確かめるには、有効な所持関係から対象の品をたどり、分割先と合流先の数量を合わせて読む。

## 共通規則にする候補を一つずつ外す

以下は各条件の役割を切り分けるための例。Leanで扱う場合、世界側がどの操作を許可したかを入力として受け取る。[Jevによる意味の照合][jev]や出目だけで、別の対象を変える権限は生じない。

| 候補と必要な情報                                                                           | 外すと許す破綻                                          | 強めると失う遊び                                                                             | 既存の検査と担当候補                                                                                       |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 許可された対象と操作を守る。世界側の許可と、必要な人の承認が要る。                         | 対象も数量も合っているが、本人が辞退した品が届く。      | 全員の承認を一律に求めると、[承認した人の分だけ成立する申請][per-recipient]ができない。      | [差分の照合][share-test]と[全員の承認][consent]はTypeScript。許可された相手に限る性質はLeanの候補。        |
| 操作ごとの増減量を守る。変更前の所持、許可数、分割・合流先が要る。                         | 2個渡す合意で渡し手から2個減り、相手に1個しか届かない。 | 全操作で総量を保存すると、[抽選の新規景品][draw]や消費が成立しない。                         | [操作の数量照合][quantity]と[分割・合流][split]がある。許可数と適用後の対応はLeanの候補。                  |
| 取り置き中の品を残す。現在の残数と予約ごとの取り置き数が要る。                             | 5個のうち4個が取り置き中なのに2個渡せる。               | 一部を取り置くと束全体を使えないなら、残る1個も渡せない。                                    | [確定時の取り置き検査][hold]はTypeScriptとNeo4j。拡張側が使える数を求める前提に含める。                    |
| 許可の外にある所持を変えない。操作が触れる範囲と、世界側が導く変更の区別が要る。           | 合意した2個の受け渡しに加え、別の人の品が消える。       | 申請で列挙したID以外の変化を禁じると、分割先の新しい束や自動で更新する要約も作れない。       | 対象外の所持を保つ性質はLeanの候補。許可する付随処理はTypeScriptで区別する。                               |
| 条件が成立した時点と、確定に必要な前提を区別する。観測した対象、時点、要件が要る。         | 材料を集め終わらないうちに予約の成果が届く。            | 見つからない事実を恒久的な否定とすると、[再挑戦][again] や後から条件を満たす工夫ができない。 | [成立待ち][ready]はTypeScriptとDB。提案の意味はJev、個別の条件や結果は世界・拡張側が決める。               |
| 読んだ版と実行世代を確かめ、同じ確定を一度だけ適用する。対象の版、要求と確定の記録が要る。 | 並行する二人が最後の品を受け取れる。                    | 申請時の在庫が少しでも変わると拒むなら、[残数が足りる受け渡し][replan] も失う。              | [再送][retry] と[競合][last]はTypeScriptとDBの結合試験で扱う。操作列の証明から通信や復旧の保証は導けない。 |

受領者、数量、対象外の所持を分けると、どの変更が許可を超えたかを追える。一つの遷移の定義から複数の性質を導けるなら、同じ検査を重ねる必要はない。既存状態を読み込む処理や許可を作る処理が誤ると、その結果を前提にした証明だけでは検出できない。

[type]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/contracts/src/world.ts#L408-L538
[change]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/contracts/src/world.ts#L638-L656
[keys]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/store.ts#L2407-L2454
[versions]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/store.ts#L4105-L4165
[edge]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/contracts/src/world.ts#L547-L636
[connection]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/model.ts#L131-L216
[holder]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/store.ts#L4506-L4515
[locate]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/belongings.ts#L370-L425
[revision]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/store.ts#L3723-L3742
[prior]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/store.ts#L4261-L4283
[end]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/store.ts#L3829-L3843
[observe]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/model.ts#L86-L108
[read]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/store.ts#L1914-L1964
[replay]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/store.ts#L3653-L3710
[receipt]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/store.ts#L4645-L4671
[scope]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/runtime/play-change-scope.ts#L13-L46
[hash]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/change-scope.ts#L1-L10
[time]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/model.ts#L44-L66
[same]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/runtime/bot-play.ts#L8697-L8836
[follow]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/runtime/bot-play.ts#L21676-L21720
[deferred]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/runtime/play-applications.ts#L625-L697
[take]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/belongings.ts#L278-L294
[parts]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/belongings.ts#L619-L694
[consume]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/belongings.ts#L570-L614
[reservation]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/runtime/bot-play.ts#L10068-L10095
[triggers]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/store.ts#L3457-L3493
[delivery]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/runtime/bot-play.ts#L9886-L9910
[conditions]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/conditions.ts#L27-L81
[draw]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/runtime/bot-play.ts#L12882-L12907
[hold]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/store.ts#L4181-L4216
[bad-edge]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/world.test.ts#L579
[missing-node]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/world.test.ts#L446
[independent]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/world.test.ts#L61
[binding]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/world.test.ts#L249
[warehouse]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/belongings.test.ts#L254
[location]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/belongings.test.ts#L166
[history]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/world.test.ts#L106
[event]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/world.test.ts#L172
[seen]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/world.test.ts#L292
[empty-set]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/world.test.ts#L366
[parallel]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/world.test.ts#L466
[retry]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/world.test.ts#L524
[last]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/belongings.test.ts#L321
[share-test]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/bot-play.test.ts#L5945
[consent]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/bot-play.test.ts#L16547
[quantity]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/bot-play.test.ts#L6227
[split]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/belongings.test.ts#L923
[again]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/bot-play.test.ts#L666
[ready]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/bot-play.test.ts#L33413
[replan]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/bot-play.test.ts#L6243
[per-recipient]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/bot-play.test.ts#L1276
[patrol]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/runtime/bot-play.ts#L9654-L9775
[past]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/bot-play.test.ts#L6118
[period]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/contracts/src/world.ts#L4-L11
[effects]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/tests/integration/world.test.ts#L133
[move]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/belongings.ts#L474-L490
[stack]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/world/inventory.ts#L137-L154
[jev]: https://github.com/KingYoSun/gestaloka/blob/4abe47da/packages/server/src/llm/craft.ts#L403-L475

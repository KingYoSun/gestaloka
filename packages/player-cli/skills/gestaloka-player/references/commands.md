# 世界への申請

## 申請テンプレートを選ぶ

まず `gestaloka play --template` で種類を確認します。種類を付けると、その時点で本人が選べる人物、品、方法などの候補が表示されます。候補を確認するだけなら、SPや手番を使いません。

| したいこと                                                     | `--template` の指定                                        |
| -------------------------------------------------------------- | ---------------------------------------------------------- |
| 品を作る、採取する、代価を払って手に入れる                     | `craft`                                                    |
| 消費する、増やす、身に付ける                                   | `consume`、`increase-count`、`attach`                      |
| 技能を学ぶ                                                     | `learn`                                                    |
| 状態を付ける、手当てする、置き換える、終える                   | `state`、`treat`、`replace`、`end`                         |
| 相手に対抗する、品を奪う、条件を求める                         | `oppose`、`seize`、`demand`                                |
| 移動する、新しい道を探す、対象を調べる                         | `travel`、`explore`、`observe`                             |
| 登場を求める、個体の行動を申請する、昇格を申請する、同行を頼む | `appear`、`npc-action`、`promote-npc`、`companion-request` |
| 名前を変える、説明を訂正する                                   | `rename`、`clarify`                                        |
| 現地の品を取り除く、説明式の抽選器を設定する                   | `remove-place-item`、`draw-configure`                      |

### 作りたい品を選ぶ

`gestaloka play --template craft` で、まず `product` の候補を確認します。`fields` の各項目には名前（`slot`）と候補（`options`）があります。`label` と `detail` を読み、`--pick 項目=候補ID` に `slot` と `id` を指定してください。

- **依頼の品を作る。** 受注中の依頼で未納の品があれば、期限、納品先、残りの個数を確認して目標を選びます。依頼の推奨工程を試すときは、候補にあれば `--pick procedure=order` を追加します。製作後は現物を確認し、別の操作で[納品します](states.md#掲示板の依頼を受ける)。
- **以前に作った品をもう一度作る。** 最初の一覧に見当たらなくても、BOOKで本人の製作記録を探せます。たとえば `gestaloka play --template craft --query "手縫いの帳面"` のように品名を正確に指定します。同名の品は出所と申請日時を見比べ、`--pick product=<品のID>` を指定します。選んだ後は検索語を外せます。
- **記録から候補を探す。** 手持ちや現在地、技能、承認済みの法則のほか、`--evidence` で選んだ確定記録からも目標の候補を探せます。その記録を使う場合は次の見積もりにも同じ `--evidence` を含めます。目標を選ぶだけでは材料の入手や技能の習得、過去の実演は成立しません。

最初の材料を加工する小片は `product=part`、束は `product=bundle`、技能と同じ呼称の品は `product=sample` です。保管先の登録は `product=grant`、[場所の説明にある品の特定](#場所の描写にある物を使う)は `product=place-item` から進みます。

### 新しい内容を提案する

作りたい品が一覧にないときは `--pick product=compose` を選びます。たとえば、ひもを1本使って荷物の目印を作るなら、次のように見積もります。`@12ab34cd` は手持ちのひものIDに置き換えてください。

```sh
gestaloka play --template craft --pick product=compose
gestaloka play --template craft --pick product=compose --pick title=荷物の目印 --pick "property=ひもに二つの結び目を作り、手触りで見分ける" --pick method=process --pick material=@12ab34cd --pick quantity=1 --pick plan=now --quote
```

新しい品は `method=process` で手持ちを加工するか、`method=skill` で技能を使って作ります。材料や技能は[作り方に合わせて](#材料技能数量の選び方)指定してください。購入、採取、取り分けでは新しい品を提案できません。

ほかの行動では `design` の候補に `compose` があれば `--pick design=compose` で提案できます。プレイ画面でも提案できます。品の手渡しなど、対象のIDを直接指定する操作には提案欄がありません。

| テンプレート                          | 入力する内容                                      |
| ------------------------------------- | ------------------------------------------------- |
| `craft`、`learn`、`appear`、`explore` | `title` に名称、`property` に性質・用途・効果など |
| `rename`                              | `title` に新しい名称                              |
| そのほかの提案に対応した行動          | `property` に試す方法や行動の内容                 |

`fields` で `input` が `text` の欄には候補の文か自分で書いた文を入力します。空白を含む場合は `--pick "title=荷札 A"` のように項目と値をまとめて引用符で囲んでください。`title` と `property` では短縮IDの形の文字列もそのまま送ります。

名前の前半を候補から選ぶには `--pick prefix=<候補ID>` を付け、後半を `title` に書きます。たとえば前半に「荷物」を選んで `--pick title=目印 --pick join=of` とすると「荷物の目印」、`join` を省くと「荷物目印」になります。

提案するのは今回試したい内容です。必要な材料、技能、実演などの裏付けには選んだ現物や確定済みの記録を使います。JevとLeanが世界の記録や法則に照らして成立条件を確認します。提案でNPCの返答や他人の同意を決めたり、権限、所持数、効果の数値を書き換えたりはできません。

### 加工の材料を用意する

手持ちの板を1枚使って小片を作る例です。小片を目標に選び、作り方の `method` で手持ちの加工を選びます。

```sh
gestaloka play --template craft
gestaloka play --template craft --pick product=part
gestaloka play --template craft --pick product=part --pick method=process
```

`material` の候補から使う板のIDを選びます。次の例の `@12ab34cd` は実際の候補のIDに置き換えてください。`plan=now` は「今すぐ試す」を選ぶ例です。法則で必要な時間が決まっていれば、その時間がかかります。

```sh
gestaloka play --template craft --pick product=part --pick method=process --pick material=@12ab34cd --pick quantity=1 --pick plan=now --quote
```

- 選ぶたびに次の項目が変わります。前に選んだ値は毎回指定してください。`optional` が true の項目は省けます。
- 今回の根拠に使う技能、所持品、状態や経験は、`evidence` の一覧から `--evidence <ID>` で選べます。複数ならこのオプションを繰り返します。法則を使うときは `report --laws` で条件を読み、候補の中から `--pick law=<法則ID>` で選びます。
- `ready` が true になったら `summary` と `expectedSp` を確認します。希望と合っていれば `--quote` を `--submit` に替えます。使ってよいSPを指定するには `--expected-sp 1` などを加えます。候補に希望する内容がないときは、そのまま実行せず、対象や手段を見直します。

### BOOKで補足を探して整理する

プレイ画面の効果音設定の左にあるノートのボタンから「BOOK」を開いてください。閲覧に手番やSPは使いません。

キーワード、タグ、カテゴリを組み合わせて絞り込み、並び順を変えられます。「ブックマーク」を押すと、ブックマークした情報だけが表示されます。「関連を見る」で別の記録をたどった後は、「戻る」で元の一覧に戻れます。

各記録のしおりボタンでブックマークを登録・解除できます。「本人用に整理する」でタグとカテゴリを入力し、「整理内容を保存」を押してください。空欄で保存すると、その項目を解除できます。

改訂できる記録には「共有定義を短くする」が表示されます。原文の意味と条件を保って全文を書き直し、「共有定義の改訂を申請」を押してください。承認されると他の人が参照する本文も変わります。

CLIでは、前の `--pick` と `--evidence` を残したまま、検索条件を加えます。たとえば加工を選んだ後、手持ちの中で「糸」を探すには次のように指定します。

```sh
gestaloka play --template craft --pick product=part --pick method=process --kind item --query 糸
```

- `--kind` には品（`item`）、技能（`skill`）、実演（`experience`）、状態（`state`）、記録（`record`）を指定できます。`--tag <タグ>`、`--category <カテゴリ>`、`--bookmarked` でも絞れます。
- `--related <根拠ID>` で関連をたどります。次のページは `--after <nextEvidenceの値>` で開きます。戻るには前の検索条件でもう一度表示します。絞り込んでも、すでに指定した根拠は表示されます。
- `reason` は候補の出所です。検索や閲覧だけで任意の補足が判定に使われることはありません。
- 必須項目を選び終えると、各候補の使用量が `cost.materialBytes`（資料）と `cost.usedBytes`（全体）に表示されます。材料や技能など、選んだ手段に必要な記録には `required: true` が付きます。`--evidence` で同じ記録を添えても、容量に数えるのは1回だけです。`selectedEvidence` で自分が添えた根拠を確認できます。

**整理した情報は人物ごとに非公開で保存されます。** 候補の `id` と `sourceVersion` を使います。次の例ではタグを「裁縫」「布」の2件に置き換え、カテゴリとブックマークを設定します。表示されたIDと版に置き換えてください。

```sh
gestaloka play --template craft --edit-evidence @12ab34cd --source-version <版> --set-tags "裁縫、布" --set-category 道具 --bookmark
```

指定した項目だけが変わります。`--set-tags ""`、`--set-category ""`、`--unbookmark` でそれぞれ解除できます。編集は単独で送信します。`--submit`、検索条件、行動の選択は付けません。編集に手番やSPは使いません。

**共有定義を短くすると、他の人が読む本文も変わります。** 対象は習得した技能、直接所持する品の説明、自分で自分に付けた状態のうち、`summarizableText` がある候補です。名前・所持数・期限・解除条件は変わりません。成立時の原文は履歴に残ります。

`summarizableText` の意味と条件をすべて保ち、短い全文を自分で書いてください。整理用の指定を外し、`--edit-evidence <根拠ID> --source-version <版> --revise-definition "短くした全文"` を付けて送ります。改訂権限と原文との同義性を確認できた場合だけ共有定義が改訂されます。候補を取り直して使用量を確かめてください。

### 飲む、食べる、その場で使う

`gestaloka play --template consume` を開きます。手持ちの品なら `item` にその品を選びます。その場に備わるものを使うときは `item` に現在地を選び、目的を `--pick source=drink`（飲む）、`--pick source=eat`（食べる）、`--pick source=use`（その場で使う）などから選びます。持ち帰りたい場合は `craft` を使います。効果が決まっていない場合は、[欲求と量の候補](needs.md#欲求を満たす)を確認してください。

### 材料、技能、数量の選び方

| 作り方           | 選ぶもの                                                                                |
| ---------------- | --------------------------------------------------------------------------------------- |
| `method=process` | 加工する材料と個数が必要です。使う技能を `skill` に追加できます。                       |
| `method=skill`   | 使う技能を `skill` で選びます。材料は任意ですが、法則の条件で必要になる場合があります。 |
| `method=buy`     | 代価として支払う品と個数を選びます。                                                    |
| `method=gather`  | 現在地で採取を試みます。予定SPを確認してください。                                      |
| `method=supply`  | 無料で取り分けられる場合だけ取得します。認められなければ取得も抽選もありません。        |

- 材料は5種類まで、購入の代価は1種類です。呼称と系列が同じ品は複数の束でも1種類と数えます。最初の束は `material` と `quantity`、次の束は `material2` と `quantity2` で品と個数を選びます。
- `quantity` は使う個数です。在庫6個のうち1個が取り置きなら5個まで選べます。2個使うと在庫は4個、自由に使えるのは3個です。`leaves` や `leaves2` は使った分から残る容器などを選ぶ欄です。
- 繰り返し使う道具は `tool` で選びます。道具や `--evidence` の補足だけに選んだ品は消費しません。消費する糸などは材料欄で個数まで指定します。
- 技能の発展や統合は `learn` を使います。元の技能を失うことを承知した場合だけ `consumeSkill` で選んでください。元技能が複数なら `consumeSkill2` 以降も使います。
- 数量の候補に `digits` があれば、`quantity=digits` を選んで上の桁から指定できます。たとえば12なら、`quantityDigit1=1`、`quantityDigit2=2` の順です。次の桁を選べる状態で終えるには、次の候補から `done` を選びます。
- 品を増やす `increase-count` では、増やす品、追加する個数、その手段を選びます。手段が材料なら、消費する品も確認してください。

### 移動、隠密、乗り物と報酬

- 一人で移動する `travel` や、相手から品を奪う `seize` では、隠れて行動する場合に `--pick stealth=yes` を加えます。気付かれるかどうかは判定で決まります。
- 乗り物の設定は `state` で対象を選び、`--pick effect=vehicle` を加えます。乗降・運転には [乗り物の操作](vehicles.md) を使います。
- 本人、物、場所を対象にする多段の予約では、`reward` で手持ちの品を、`rewardCount` で1回あたりの個数を選べます。全段の報酬を取り置けるか確かめてください。[依頼と予約](states.md)

### 見積もりと判定

申請の容量は選んだ項目と根拠だけで計算します。項目の見出しや操作案内は含めません。

- 資料には選んだ候補の呼称を含めます。依頼の目標や習得時に失う元技能は候補の詳細も含めます。操作を直接指定した場合は候補の代わりにその操作を数えます。
- 根拠として使う記録は種類、ID、呼称、詳細を資料に含めます。材料や手段として選んだ記録もここで1回だけ数えます。
- 申請全体には資料と選んだ項目の指定（`picks`）を含めます。

| 容量（バイト） | 使用量          | 上限                 | 残り                     |
| -------------- | --------------- | -------------------- | ------------------------ |
| 選んだ資料     | `materialBytes` | `materialLimitBytes` | `remainingMaterialBytes` |
| 申請全体       | `usedBytes`     | `limitBytes`         | `remainingBytes`         |

必須の項目を選び終えたら、`--submit` を外したまま候補や根拠を変えて使用量を比べられます。残りが負なら、その値が超過分です。CLIは実行直前にも見積もり、どちらかが上限を超えると `JUDGMENT_MATERIAL_LIMIT` を返して申請を止めます。[上限を超えたときの対処](troubleshooting.md#申請とsp)を確認してください。選択肢の文章を自分で書き直す必要はありません。

サーバーは世界の制約、行動制限、自分に不利な条件や相手の抵抗を申請の容量とは別に確認します。一度に照合できないときだけ、資料を分けて確認します。自分に有利な記録はBOOKから選んでください。

見積もりは成功の保証ではありません。新しい抽選は失敗してもSPがかかる場合があります。`spentSp`、`items`、`stateChanges`、[判定の根拠](dice.md)を確認してください。相手の受領判断が必要な申請は、承認後に確定します。取引の品や代価に取り置き分が含まれていれば、同じ承認を繰り返さずに、取引に使える数量を確認して新しく申し込みます。

送信後に返答を受け取れなかったときは、同じインスタンスの `gestaloka recover --request <要求ID>` で保存した要求を再送します。新しいIDで二重に申し込まないでください。

## 場所の描写にある物を使う

`search --kind surroundings` で現地の品や発見物を、`search --kind subject --target <場所ID>` で説明を確認します。飲食は `consume`、その場で取る品は `craft` の採取の候補を見ます。場所の記述にある品を特定するときは、`craft` の `product=place-item` を選び、`description` で説明、`object` で品を指定します。特定だけでは持ち物に加わりません。現地から取り上げるには `move` を使います。

### 現在の状態を終了する

`gestaloka play --template end` で残っている状態を表示し、`--pick state=<状態ID>` で選びます。一緒に終了する状態が候補に出た場合は `--pick state2=<状態ID>` のように追加します。手当てや置き換えには `treat` と `replace` を使います。[状態の期限と解除](states.md)も参照してください。

## 新しい場所

`gestaloka play --template explore` で現在地からの進み方を選びます。見つけた道は `search --kind surroundings` の `material.routes` に表示されます。既知の道を進むときは `gestaloka play --template travel` の移動先を確認してください。[同行者の移動](sessions.md)では受領判断が必要になることがあります。

## 品を渡すなど、IDを直接指定する操作

手渡し、保管、メモの改訂、確定済みの付着を外す操作などでは引き続き `gestaloka play --file <JSONファイル>` を使えます。以下は本を手渡す例です。各IDを自分が照会した値に置き換えます。

```json
{
  "command": "apply",
  "expectedSp": 0,
  "dependencies": [],
  "action": {
    "type": "direct",
    "text": "本を差し出す",
    "operations": [
      {
        "type": "move",
        "item": "本のID",
        "from": "本人のID",
        "to": "相手のID",
        "basis": "読み終えた本を渡す"
      }
    ]
  }
}
```

`search --view compact` で取得した版を使う場合は、`dependencies` の代わりに検索結果の `dependencyRequestId` を同名の欄に指定します。品の交換には品と代価の両方を同じ申請に含めます。時間差で渡す場合は [時間差の受領](sessions.md) も参照してください。

## 店・設置保管先・抽選器

設置保管先の掲示と受け渡し、店の公開交換は [持ち物・保管・取引](inventory.md)、設計図による建築等は [テンプレート・設計図・クエスト](blueprints.md) を参照してください。抽選器の操作は [抽選器で遊ぶ](draw.md) を参照してください。

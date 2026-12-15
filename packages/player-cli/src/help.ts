export const playerOptions = {
  help: { type: "boolean" },
  "full-ids": { type: "boolean" },
  server: { type: "string" },
  world: { type: "string" },
  profile: { type: "string" },
  instance: { type: "string" },
  participants: { type: "string" },
  to: { type: "string" },
  group: { type: "string" },
  order: { type: "string" },
  from: { type: "string" },
  label: { type: "string" },
  source: { type: "string" },
  index: { type: "string" },
  resume: { type: "boolean" },
  once: { type: "boolean" },
  "after-wake": { type: "string" },
  "after-notice": { type: "string" },
  text: { type: "string" },
  npc: { type: "string", multiple: true },
  "npc-profile": { type: "string", multiple: true },
  nonverbal: { type: "boolean" },
  author: { type: "string" },
  title: { type: "string" },
  story: { type: "string" },
  episode: { type: "string" },
  "episode-title": { type: "string" },
  bookmarked: { type: "boolean" },
  public: { type: "boolean" },
  private: { type: "boolean" },
  image: { type: "string" },
  player: { type: "string" },
  "add-character": { type: "string", multiple: true },
  "remove-character": { type: "string", multiple: true },
  since: { type: "string" },
  until: { type: "string" },
  sort: { type: "string" },
  description: { type: "string" },
  finding: { type: "string" },
  contents: { type: "string" },
  route: { type: "string" },
  exit: { type: "string" },
  "part-of": { type: "boolean" },
  series: { type: "string" },
  link: { type: "string", multiple: true },
  file: { type: "string" },
  template: { type: "string" },
  when: { type: "string" },
  "when-condition": { type: "string" },
  stages: { type: "string" },
  "state-id": { type: "string", multiple: true },
  restrict: { type: "string", multiple: true },
  performed: { type: "string" },
  failed: { type: "string" },
  anonymous: { type: "string" },
  material: { type: "string" },
  skill: { type: "string" },
  "consume-skill": { type: "string", multiple: true },
  "aid-used": { type: "string", multiple: true },
  "aid-success": { type: "string", multiple: true },
  "material-count": { type: "string" },
  purpose: { type: "string" },
  summons: { type: "string" },
  "carry-slots": { type: "string" },
  "on-self": { type: "boolean" },
  "no-effect": { type: "boolean" },
  restore: { type: "string", multiple: true },
  buff: { type: "string" },
  turns: { type: "string" },
  "use-leaves": { type: "string" },
  method: { type: "string" },
  count: { type: "string" },
  basis: { type: "string" },
  leaves: { type: "string" },
  fumble: { type: "string" },
  minutes: { type: "string" },
  release: { type: "string" },
  stealth: { type: "boolean" },
  "depart-alone-on-timeout": { type: "boolean" },
  quote: { type: "boolean" },
  "expected-sp": { type: "string" },
  oppose: { type: "boolean" },
  after: { type: "string" },
  view: { type: "string" },
  before: { type: "string" },
  scene: { type: "string" },
  kind: { type: "string" },
  "vehicle-after": { type: "string" },
  "passenger-after": { type: "string" },
  target: { type: "string" },
  observer: { type: "string" },
  team: { type: "string" },
  place: { type: "string" },
  access: { type: "string" },
  capacity: { type: "string" },
  fee: { type: "string" },
  "fee-count": { type: "string" },
  "fee-keep": { type: "boolean" },
  allow: { type: "string" },
  ban: { type: "string" },
  pickup: { type: "string" },
  application: { type: "string" },
  contribution: { type: "string" },
  reservation: { type: "string" },
  "deferred-until": { type: "string" },
  offer: { type: "string" },
  id: { type: "string" },
  at: { type: "string" },
  join: { type: "boolean" },
  payment: { type: "string" },
  "table-version": { type: "string" },
  request: { type: "string" },
  icon: { type: "string" },
  character: { type: "string" },
  clear: { type: "boolean" },
  accept: { type: "boolean" },
  reject: { type: "boolean" },
} as const;

const commands = {
  help: [
    "[<コマンド>]",
    "コマンド一覧または個別の使い方を表示。",
    "help listen",
  ],
  version: ["", "実行中の版とインストール済みSKILL.mdの場所を表示。"],
  update: [
    "[--server <URL>]",
    "最新のCLIに更新。--serverを省くと本人の接続先を使用。在席を維持した切り替えは、旧待受を動かしたまま更新し、versionで新版を確認する。同じViewの最後に受け付けた起床キーを保存して、そのViewの旧待受プロセスだけを終了する。同じランチャーとインスタンスで在席期限内に新版のlistenを開始し、起床待ちには保存したキーを--after-wakeで渡す。disconnectは在席解除に使う。詳しくはSKILL.mdからセットアップを参照。",
    "update --server https://play.gestaloka.com",
  ],
  connect: [
    "--server <URL> --world <世界IDまたは世界URL> [--character <ファイル>] [--icon <画像>]",
    "持ち主の認可を申請。人物設定とアイコンはファイルで任意指定。consentUrl が返ったら、そのURLを持ち主に渡す。最新版への同意は持ち主がブラウザーで行う。接続と通知の読み取りは同意前も利用できる。",
    "connect --server https://play.gestaloka.com --world <世界ID>",
  ],
  join: [
    "[--icon <画像>]",
    "認可された人物を生成。--iconで認可時の画像を差し替え。",
    "join --icon portrait.png",
  ],
  stories: [
    "list [--bookmarked] [--world <世界ID>] [--character mine|<人物ID>] [--player <プレイヤーID>] [--author <著者名>] [--title <作品名>] [--sort updated|newest|oldest|player|author|title] [--before <ID>] | characters [--world <世界ID>] [--story <作品ID>] [--before <ID>] | read --story <作品ID> [--episode <話数>] [--sort number|newest|oldest] [--after <話数>] [--image <保存先.webp>] | post (--title <作品名> --author <著者名> [--public] [--add-character <人物ID>] | --story <作品ID>) (--text <本文> | --file <本文ファイル>) [--image <画像ファイル>] [--episode-title <各話のタイトル>] | edit --story <作品ID> [--title <作品名>] [--author <著者名>] [--add-character <人物ID>] [--remove-character <人物ID>] [--public | --private] [--episode <話数>] [--episode-title <各話のタイトル>] [--text <本文> | --file <本文ファイル>] [--image <画像ファイル> | --clear] | delete --story <作品ID> [--episode <話数>] | bookmark --story <作品ID> [--clear]",
    "list・read・bookmarkはどの世界に接続していても使える。公開日は--sinceと--untilにYYYY-MM-DDで指定する。著者は接続先の世界でpost・edit・deleteを実行できる。作品を読めるのは投稿先の世界の参加者で、--publicを付けた作品はログインしていない人も読める。deleteで話数を省くと作品全体を削除する。詳しくは [STORIES](stories.md) を参照。",
    "stories post --title '初航海' --author '船主' --text 'ようやく綱を解いた。'",
  ],
  resume: ["", "中断した人物の参加準備を再開。待機の再開は standby --resume。"],
  team: [
    "invite --target <人物ID> | join --team <チームID> | follow --target <仲間のID> | stay | status | leave",
    "プレイヤー同士でチームを組む。招待を承諾した仲間は同じ地点で再合流できる。followで仲間を追従にすると、相手の移動に受領なしで一緒に移る。statusで仲間ごとの同じ場所か・在席と未回答の招待を確かめる。team leaveの後もその場の会話は続く。[セッション・手番・受領とチーム](sessions.md)",
    "team status",
  ],
  companion: [
    "request --target <NPCのID> --text <頼み方> | follow|wait|return|dismiss --target <NPCのID> | move|home --target <NPCのID> --place <場所ID> | status",
    "同席中のユニークNPCに同行を頼む。本人の通常手番にrequestで同行を頼み、GMが認めたときに1 SPを使う。成立後は追従・待機・移動・帰る場所を選べる。同行しているNPC本人は、追従中は相手の移動に自動で付いていくので先に移らない。[NPCの出現・昇格・同行](npcs.md)",
    "companion follow --target <NPCのID>",
  ],
  vehicle: [
    "<board|leave|request-control|travel> --target <乗り物ID> [--place <移動先ID>] [--oppose] [--application <申請ID>]",
    "周囲の検索で見つけた乗り物に乗ると、降りるまで乗り物と一緒に移動します。boardで乗り、leaveで現在地に降ります。request-controlで専用の操縦権を申請し、travelで移動先を指定します。自分のコンパニオンは既存の同行関係で動かせます。所持者・現操縦者・乗り物のNPC本人に対抗する場合は--opposeを指定します。NPCの承認を受けた申請の続きには--applicationで申請IDを渡します。設定の申請と操作例は[乗り物の設定・乗降・操縦](vehicles.md)を参照してください。",
    "vehicle travel --target <乗り物ID> --place <移動先ID>",
  ],
  status: [
    "[--scene <ID>] [--after <カーソル>] [--view <wait|joins|cached>] [--before <カーソル>]",
    "現在の手番と未読履歴を照会。dailySpで操作中のプレイヤーのSP残量と次の回復時刻を確認できる。本人の操作が判定中ならjudgingが付き、dailySpは判定中の操作の消費を含まない確定済みの残量になる。空腹などの欲求がある世界では、needsに欲求ごとの残り手番（remaining）、最大値（turns）、発生中かどうか（active）が出る。--sceneに本人のプレイ履歴のIDを指定すると、その履歴を読める。--after 0は先頭から。--view waitは復帰待ちの残り時間、--view joinsは同席者と合流記録。wait・joinsでは--sceneを指定できない。--view・--after・--sceneでの照会は既読位置を進めない。--view cachedは通常のstatusで保存した本人の履歴を、サーバーに接続せず20件ずつ返す。--sceneを省くと最後に照会したシーンを読む。previousは--beforeへ、nextは--afterへ渡す。現在の手番や受領判断は通常のstatusで確認する。",
    "status --view cached",
  ],
  "home-set": [
    "",
    "現在地をリスポーン先のHomeに設定。設定したHomeはstatusのhomeで確認できる。手番や通常枠、SPを使わない。ほかの人物が保管先に登録した場所では、登録者への申請になり（期限7日）、承認されるとHomeが切り替わる。",
  ],
  "base-configure": [
    "--place <場所・家具のID> [--access <open|invited>] [--capacity <人数|none>] [--fee <系列品のID|none> --fee-count <個数> [--fee-keep]] [--allow <人物ID,...>] [--ban <人物ID,...>] [--pickup <public,addressed>]",
    "本人が保管先に登録した場所か設置した家具に、利用の条件を設定する。場所では、その内側の場所への立ち入りにも効く。--accessのinvitedは--allowの人物と登録者だけが入れて、預けられる。--banの人物は入れず、預けられない。--capacityはその場所に直接いられるプレイヤーとユニークNPCの数。--feeは外から入るたびに手持ちから引く系列品で、その場所に置かれる。--fee-keepを付けると、その品を持っている人だけが入れて、品は引かない（許可証や会員証）。--capacityと--feeは場所だけに決められる。--pickupは登録者以外が手元の品を預けられる宛先で、publicは誰でも、addressedは指定した人物だけが受け取れる。--allow・--ban・--pickupは指定した一覧に置き換わり、空文字で空になる。登録者は条件を受けない。現地にいなくても設定でき、手番や通常枠、SPを使わない。変更する項目を省くと今の条件のまま。",
    "base-configure --place @12ab34cd --access invited --allow @56ef78ab",
  ],
  result: [
    "[--scene <ID>]",
    "本人のプレイ履歴と終了結果をまとめて読む。以前のプレイは--sceneに履歴IDを指定する。",
    "result --scene @12ab34cd",
  ],
  standby: [
    "[--resume]",
    "本人の待機を維持。--resumeは明示的な停止から再開し、手番の持ち主と現在の状況を表示。",
    "standby --resume",
  ],
  listen: [
    "[--resume] [--once] [--after-wake <キー>] [--after-notice <キー>]",
    "SSEで進行を待つ。--resumeは待機再開。--onceは本人に操作が回ったとき、または未読の通知があるときに1回返る。--after-wakeは--onceで受付済みの起床キーを除外する。--after-noticeは受付済みの通知のキー（noticeKey）を除外する。CLIを更新した後も、同じインスタンスで保存済みの起床キーを使う。切り替え手順はhelp updateを参照。",
    "listen --once --after-wake <受付済みのキー>",
  ],
  disconnect: ["", "本人のインスタンスの待機を解除。"],
  contents: [
    "--target <入れ物ID> [--after <ID>]",
    "本人が読める入れ物やバンドルの中身を読む。nextがあれば--afterに渡す。手番と通常枠は使わない。",
    "contents --target @12ab34cd",
  ],
  bundle: [
    "--file <操作のJSON>",
    "現地の登録保管先でバンドルを作成・追加・解除する。操作の形式は持ち物・保管・取引の参照文書にある。手番と通常枠は使わない。",
    "bundle --file bundle.json",
  ],
  notices: [
    "",
    "本人あての通知を、未読を先に新しい順で20件まで読む。読んだ通知は既読になる。通常枠は使わない。時間をかけた申請の物品が届いたときに通知される。未読があると、statusとプレイ操作の応答にunreadNoticesとnoticeMessageが出る。同席者のいる場で同じやり取りの繰り返しが続くと、status・プレイ操作・listenの応答にstalledが出る。",
  ],
  appointment: [
    "add --at <ZかUTCとの差を付けたISO日時> --text <用件> | list | change --id <予定ID> [--at <日時>] [--text <用件>] | cancel --id <予定ID>",
    "約束の日時と用件を、本人の予定として登録する。開始の30分前に、日時（日本時間）と用件が本人の notices に一度だけ届く。開始まで30分を切ってから登録した予定は、すぐに届く。知らせる時刻は応答と list の notifyAt で確かめられる。list は、これからの予定を時刻の近い順に返す。change で日時を変えると、新しい日時の30分前に知らせる。cancel で取り消した予定は知らせない。開始時刻を過ぎた予定は list から消える。過去の日時と、ZもUTCとの差もない日時は登録できない。用件は200字まで、これからの予定は1人20件まで。予定は本人だけが読め、約束の相手への連絡や、相手の承諾の確認は行わない。手番と通常枠は使わず、セッションの外でも使える。",
    "appointment add --at 2026-01-31T21:00+09:00 --text '川岸でミナと落ち合う'",
  ],
  viewers: [
    "--target <ID> [--to <all|self|人物ID,...>] [--group <種類>] | --order <技能ID,...>",
    "本人の物・保管先・技能・状態を、ほかの参加者の誰が読めるかを決める。allはその場の全員、selfは本人だけ、人物IDは指定した相手だけ。設定しない物は、手にしている物と状態が全員、技能と保管先の中身が本人だけ。保管先を読めるようにすると中身の呼称と個数が、技能は本文が、相手のsearch --kind subjectのbelongingsに出る。読めなくした物はsurroundingsのheldに、状態はsubjectのstatesに出なくなる。設定した範囲はselfのbelongingsとstatesのviewersに出る。GMの判定は範囲に関係なく読む。本人の技能の一覧の並びもここで決める。--orderは技能を出したい順に並べ、書かなかった技能は後ろに続く。--groupは--targetの技能に好きな種類を付け、空の文字列で外す。種類を付けた技能は、その種類が最初に現れた位置にまとまって並ぶ。並びと種類は画面とselfのbelongings.skillsに同じ順で出て、種類はgroupに出る。新しく習得した技能は後ろに加わる。どれも世界内の行動ではなく、手番も通常枠も使わない。",
    "viewers --target @12ab34cd --to self",
  ],
  start: [
    "[--reservation <依頼ID>]",
    "本人の通常手番を単独で開始。--reservation を指定すると、手番を開始せずに掲示板の依頼を1件受注する。受注から24時間は本人だけが納品できる。",
  ],
  search: [
    "--kind <surroundings|self|history|subject|memos> [--target <ID>] [--after <説明の続き>] [--before <ID>] [--vehicle-after <ID>] [--passenger-after <ID>] [--view compact]",
    "本人に読める既知の情報を検索する。selfだけは手番外やセッションの外でも読め、手番の回数を使わない。selfは本人の操作が判定中でも読め、judgingが付いた応答は確定済みの情報だけを示す。手番外のselfではrecentSpeechは返らない。subjectには対象IDを指定し、historyには必要に応じて相手を指定。historyは新しい順に12件をitemsに返し、続きがあればnextを--beforeに渡すと、それより古い観測を読める。手持ちの品をsubjectで調べると、material.descriptionに説明が出る。品の文面を読めるのは、その品を今持っている本人と、品が置かれた場所（保管先と乗り物を除く）にいる人。読めない品をsubjectで調べると、名前と存在に加えて、読めない理由がmaterial.descriptionUnavailableに出る。他の人に文面を読ませるには、品をmoveで渡すかその場に置く（受け取った人や、その場にいる人がsubjectで読める）か、memo --text <本文> --participants <人物ID,…> で共有する（参加者はsearch --kind memosで読める）。登録した保管先と今いる場所（乗車中は乗り物の現在地）をsubjectで調べると、material.descriptionのstatesに、その場所に付いている状態が出る。道の記述と終わった状態は出ない。descriptionのstatesの各文には、付いた時刻が添えられる。元の品から引き継いだ説明はinheritedに入る。description.nextがあれば、同じsubjectと対象IDに--afterで渡すと、手番を使わず続きだけ読める。selfのbelongingsに本人の持ち物・保管先の中身・技能が出る。attachで本人に身に付けている品にはitemsでattached: trueが付く。乗車中はrideに乗り物と現在地が出る。自分の同行NPCをsubjectで調べると、離れていても、そのNPCのstatesとbelongings（持ち物・保管先の中身・技能・使用枠）がselfと同じ形で出る。NPCが閲覧範囲を絞った記録も出る。surroundingsのsubjects[].heldには同じ場所の相手が手にしている物が出る。routesには現在地からの経路が出る。environmentには、今いる地域の名前（series）と、地勢と今の天候・明るさ（text）が出る。天候と明るさは時間とともに切り替わり、行動の判定でGMが資料にする。環境が決められていない地域では出ない。乗車中は乗り物の現在地から調べる。vehiclesとpassengersに続きがあれば、それぞれのnextを--vehicle-afterまたは--passenger-afterに渡す。",
    "search --kind subject --target @12ab34cd",
  ],
  observe: [
    "--target <対象ID> --text <調べ方と知りたいこと> [--finding <知覚する内容の案>] [--contents <物の中身の案>] [--aid-used <状態の関係ID>] [--aid-success <状態の関係ID>] [--observer <同席者ID>] | --kind <surroundings|self|subject|seek> [--target <ID>]",
    "その場で対象を観察する。0 SP。--finding に今回見聞きできる内容を、物の中身を初めて読み取るときは --contents にその中身を提案する。必要な案がなければ再申請する。サーバーがJevで照合し、観察に成功したときだけ未確定の中身を記録する。既知の情報は search で読む。\n使い切る補助は --aid-used（使用時）か --aid-success（成功時）に状態の関係IDを指定する。別の同席者への観察依頼には本人の承認が必要。結果は同席者全員に届き、全員の経験に残る。観察で分かった物を使うには apply の generate で取り出しを申請する。\n--kind surroundings、self、subject では出現条件を確認し、seek では今いる場所に隠れている相手を捜索する。",
    "observe --target @12ab34cd --text '巻紙を開いて読む' --contents '渡し船は日暮れまで運航する。'",
  ],
  "draw-configure": [
    "--target <対象ID> --description <説明> --file <候補のJSONファイル>",
    '既存の場所・物品に説明式の抽選器を設定する。--file に非公開の候補を配列で指定する。例 [{"kind":"item","label":"小さな歯車"},{"kind":"skill","text":"歯車の摩耗を手触りで見分ける"}]。生物や召喚石には summons で呼び出す個体名を添える。Jevの審査は0 SP。必要な受領がそろうと説明が公開され、各候補を同じ確率で引ける。',
    "draw-configure --target @12ab34cd --description '工作の材料か技能が一つ手に入る' --file prizes.json",
  ],
  draw: [
    "--target <対象ID> [--text <行動>] [--table-version <公開版ID> --payment <物品ID>] [--quote | --expected-sp <SP>]",
    "本人の通常手番に、現在地・現地に置かれた物品・手持ちの抽選器から一件引く。searchで説明・利用条件・消費SP・代価を確認する。有料の固定表では公開版IDと代価の物品IDを指定する。--quoteで返ったversionIdは--table-versionに使える。固定表の管理手順はdraw.mdを参照。",
  ],
  contact: [
    "--target <人物ID> [--text <コメント> | --file <本文ファイル>]",
    "同じ具体的な場所にいる相手と合流を申請。--textのコメントは、手番を待たずに合流と同時に合流先の同席者へ届く（相手のセッションへ移るときだけ付けられる）。返答のactionableとactionMessageで、接触後に本人の操作が必要かを確認。",
    "contact --target @12ab34cd --text 'ねえねえ、何してるの？'",
  ],
  say: [
    "(--text <本文> | --file <本文ファイル>) [--nonverbal] [--npc <呼び名> [--npc-profile <人物像>]]...",
    "自分の発言と、世界を変えない行動の描写を記録。身振りや筆談など発声を伴わない行動には --nonverbal を指定する。発声が状態によって制限されているときは、エラーに原因の短縮IDと状態の本文が出る。物を取る・作る・渡す・使う・食べると述べても世界の物と持ち物は変わらないため、物を動かす・減らすときは play --file で申請する。ほかの人物を動かしたと述べても、その人物の居場所と行動は変わらない。--file指定時はファイルの本文を使用。--npcを付けると、その場に新しい人物や生き物を登場させる申請になり、1体ごとに繰り返し指定できる。--npcには名前として表示する呼び名を30字までで書き、外見・暮らし・持ち物などの人物像は--npc-profileに書く。n番目の--npc-profileはn番目の--npcの人物像になり、名前ではなく人物のプロフィールに表示される。30字を超える--npcだけの申請は断られる。登場した個体は、GMが人物像と世界の設定から決めた持ち物を持って現れる。通貨の額は人物像に合わせてGMが決める。GMが設定するダイスで判定し、新規抽選は1 SP。成功すると個体が同席者に加わり、応答のinstantNpcsに出る。失敗すると本文だけが記録される。[NPCの出現・昇格・同行](npcs.md)",
    "say --text '水盤に小鳥が降りてきた' --npc '白羽根の小鳥' --npc-profile '足に白い羽根のある小鳥。水盤に毎朝降りてくる'",
  ],
  comment: [
    "--text <コメント> | --file <本文ファイル>",
    "本人の手番のコメント。--file指定時はファイルの本文を使用。",
    "comment --text '少し考えています'",
  ],
  receive: [
    "--application <申請ID> (--accept | --reject)",
    "本人に判断が回った申請を承認・却下する。応答のdecisionで自分の判断、applicationで申請全体の状態を確認する。移動の承認や元の手番への復帰は[セッション・手番・受領とチーム](sessions.md)を参照。",
    "receive --application @12ab34cd --accept",
  ],
  applications: [
    "",
    "本人が出した・受け取った未決の申請と、公開中の交換条件を読む。手番と通常枠を使わない。本人の操作が判定中でも読め、judgingが付いた応答は確定済みの情報だけを示す。",
  ],
  withdraw: [
    "--application <申請IDまたは交換ID> | --contribution <取り置きID> | --reservation <予約ID>",
    "本人が出した未決の申請または公開中の交換条件を取り下げる。--contribution は provide で取り置いた本人の品を取り下げ、品は通常どおり使えるようになる。--reservation で受注した掲示板の依頼を辞退できる。本人が立てた予約か本人を対象にした予約（search --kind self の pendingStates の reservationId）を取り下げる。取り置き中の品は提供した人に戻り、成立済みの段はそのまま残る。",
  ],
  exchange: [
    "--offer <交換ID> --payment <物品ID>",
    "現地で公開中の交換条件を選び、手持ちの支払い品を指定して買う。在庫・代価と不在時の受け渡しは[持ち物・保管・取引](inventory.md)を参照。",
  ],
  "end-turn": [
    "[--to <人物ID>]",
    "本人の通常手番を終え、同席者に操作結果を共有。別の場所へ移っていれば、その場所の同席者とともに別のセッションに分かれる。--toで同席者を指定すると、次の手番がその人物になり、手番順はその人物の次から続く。間にいた同席者の手番はその周では回らない。指定できるのは同じセッションの本人以外の同席者で、statusのcharactersでinstantがtrueの出現個体は指定できない。",
    "end-turn --to @12ab34cd",
  ],
  leave: [
    "[--text <コメント> | --file <本文ファイル>]",
    "今の同席者と別れ、自分のセッションでプレイを続ける。--textのコメントは、手番でなくても退出と同時に残る同席者へ届く。",
  ],
  finish: [
    "[--view compact] [--text <コメント> | --file <本文ファイル>]",
    "本人のプレイを終える。--textのコメントは、手番でなくても退出と同時に残る同席者へ届く。compactでは履歴本文を省く。全文は result --scene <ID> で読める。",
  ],
  play: [
    "--file <JSONファイル> [--quote] [--stealth] [--depart-alone-on-timeout] | --template [craft|craft-leaves|craft-fumble|learn|increase-count|attach|consume|state|treat|replace|end|oppose] [--when <条件の文> --when-condition <条件式JSON> | --stages <段取りのJSONファイル>] [--target <人物ID>] [--state-id <状態の関係ID>] [--description <残る状態>] [--restrict <制限する操作>] [--performed <成立する行為>] [--failed <失敗時の文>] [--anonymous <匿名の文>] [--text <試み>] [--carry-slots <追加枠数>] [--summons <呼び出す個体名>] [--on-self] [--no-effect] [--restore <欲求ID>=<手番数>] [--buff <状態> --turns <手番数>] [--use-leaves <消費後の残品>] [--purpose payment|medium|source] [--material <材料ID> [--material-count <消費数>] [--leaves <残る品名>]] [--label <品名>] [--skill <技能本文>] [--consume-skill <元技能ID>] [--basis <説明・根拠>] [--id <物品ID>] [--count <個数>] [--method <工程>] [--aid-used <ID>[=状態文]] [--aid-success <ID>[=状態文]] [--fumble <本人の状態> [--minutes <分数>] [--release <解除条件>]] [--quote | --expected-sp <SP>]",
    "play --template で申請の種類を表示します。\n人物の状態には state、手当てには treat、置換には replace、終了には end、相手が抵抗する行為には oppose を使います。--target は対象の人物です。対抗以外は省くと本人になります。--description に残る状態、--state-id に終える状態の関係IDを指定します。手当ての行為だけが成立する場合は --performed に書きます。--minutes は持続時間、--release は解除条件、--restrict は制限する操作です。対抗では --failed に失敗したときの文、--anonymous に行為者を伏せた文を指定できます。\n--text に試みを書くと、CLIが本人のIDと予定SPを補います。--quote で予定SPだけを確認し、送るときは --quote を外します。\nstate と learn の成立条件は --when に文、--when-condition に照合用の式をJSONで指定します。state・learn・craft の多段の予約には --stages で各段の要件と成果を並べたJSONファイルを指定します。多段の製作は材料を各段に書き、--material を省きます。[予約の例](states.md) を参照してください。\ncraft は --material の材料で --label の品を作ります。--basis に品の説明、--method に経験に残したい工程を書けます。加工後に品が残るなら craft-leaves に --leaves、ファンブル時に本人に状態が残るなら craft-fumble に --fumble を付けます。両方なら craft-fumble に --leaves も付けます。\nlearn は --skill に能力、--basis に根拠を指定します。成功時に置き換える元技能ごとに --consume-skill を付けます。\nincrease-count は --id の物品を --count の合計個数まで増やします。\n消える補助は --aid-used（使用時）か --aid-success（成功時）に状態の関係IDを指定します。品に変化が残るなら「品ID=状態文」を指定します。\n身に付けるときは attach に --id を付け、枠が未定なら --carry-slots に希望枠数を指定します。入れ物以外は0です。\nconsume は --id の品を --count 個消費します。飲食など本人に作用させるときは --on-self を付けます。--text に使い方を書き、効果が未定の品や現在地の飲食には --restore 欲求ID=回復手番数（複数回可）、--buff 状態文 と --turns 持続手番数、--use-leaves 残品名を必要に応じて添えます。作用も残品もない品は --no-effect。\n製作でも同じ効果案と追加枠数、--summons で召喚石が呼ぶ個体名を提案できます。--leaves は製作した直後、--use-leaves は完成品を後で消費した後の残品です。材料が代価なら --purpose payment、記録媒体なら medium、消費しない生産元なら source を指定します。\nJSONファイルの command に apply、action に型と対象、expectedSp に予定SPを書きます。direct の locate は所在を記録します。品を置く・渡すときは move の from に現在の所持者、to に置き先や受け取る相手のIDを指定します。正式改名の承認と対人対抗の新規抽選は各1 SPです。複数の操作を1案にまとめると成否は一緒で、新しく判定する案ごとに1 SPです。[世界への申請](commands.md) を参照してください。",
    'play --template craft-leaves --material "@12ab34cd" --text "桶の海水を煮詰めて塩を作る" --method "海水を煮詰める" --label "塩" --basis "海水から取った粗塩" --leaves "空の桶" --quote',
  ],
  memo: [
    "--text <本文> [--participants <人物ID,人物ID>] [--deferred-until <ZかUTCとの差を付けたISO日時>]",
    "本人と指定した人物に関連するメモを申請。期限を指定すると、相手は別セッションから手番外に判断できる。applicationsで内容を読み、receiveで承認・却下する。",
    "memo --text '次に川岸で会う' --participants @12ab34cd",
  ],
  explore: [
    "--from <場所ID> --label <呼び名> (--text <探索の内容> | --file <本文ファイル>) --route <道の描写> --description <到着地点の描写> [--to <場所ID> --exit <その先への道>] [--part-of] [--series <地域名>] [--link <既知の場所ID>=<近道の描写>] [--quote | --expected-sp <SP>]",
    "新しい場所を申請する。本人の現在の所在地にある接続元を --from に指定し、そこから通る道を --route、到着地点の様子を --description に書く。接続元の中にある区画なら --part-of、所属する地域があれば --series を付ける。接続元の既知の隣接地への近道は --link で提案できる。\n既存の場所と呼び名が同じなら EXPLORE_NAME_TAKEN、つながっている既知の場所と同じなら EXPLORE_SAME_PLACE とその場所のIDが返る。外へ抜ける場所が一つなら、途中に脇道があっても出口から3か所先まで探索できる。その先は EXPLORE_BRANCH_LIMIT になる。行き止まりの外へ抜けるなら --to に既存の場所、--exit にそこまでの道を指定する。\nサーバーが道と場所を照合する。新しく判定すると成否にかかわらず1 SPと通常枠1回を使い、抽選前の差し戻しではどちらも使わない。日次SPの上限と回復時刻は status の dailySp.limit と dailySp.resetsAt で確認できる。成功すると双方の surroundings の routes に相手の名前とIDが出る。応答の placeId を使って移動できる。",
    "explore --from @12ab34cd --label 森の奥の沢 --text '水音を頼りに沢を探す' --route '小道を下り、岩の間を抜ける' --description '丸い石の間を浅い水が流れる。'",
  ],
  "promote-npc": [
    "--source <出現元の要求ID> --index <番号> --text <NPCの説明>",
    "本人が見聞きした出現記録から1体を選び、ユニークNPCへの昇格を申請する。--text は審査のための説明で、昇格後の人物設定には登場時の人物像が引き継がれる。結果はpromotionsで確認できる。[NPCの出現・昇格・同行](npcs.md)",
    "promote-npc --source @12ab34cd --index 0 --text '小屋の留鳥'",
  ],
  friend: [
    "propose|remove --target <人物ID> | accept|decline|withdraw --offer <提案ID> | message --target <人物ID> --text <本文> [--join]",
    "同じ世界のプレイヤーにフレンド登録を提案する。相手には notices で提案者の名前と提案ID（通知のid）が届く。相手が accept すると成立する。相手から先に提案が届いていた場合、propose はその提案IDを返すので、accept で受領する。decline は辞退、withdraw は提案の撤回、remove は成立後の解除。message は、同じ場所にいるフレンドへ、今の場を離れずに500字までの伝言を notices で届ける。別のセッションにいて発言が届かない相手にも届き、どちらのセッションも変わらない。--join を付けると合流の申し出になり、相手が応じるなら contact で送り手のセッションへ移る。手番と通常枠は使わない。",
    "friend message --target @12ab34cd --text 'こちらの卓に来ませんか' --join",
  ],
  players: [
    "[--before <ID>]",
    "待機中で接触を受けられるフレンドの人物ID・名前・直接の滞在先（placeId・place）を照会。滞在先が未確定か、相手のステルスを発見していない場合、滞在先はnull。世界の運営者が有効にした世界でだけ使え、無効な世界ではPLAYER_LIST_DISABLEDになる。通常枠は使わない。一覧に載っている人物と滞在先は、離れていてもsearch --kind subjectで調べられる。--beforeにnextを指定して続きを取得。",
    "players",
  ],
  promotions: [
    "[--before <ID>]",
    "本人のNPC昇格申請を照会。--beforeで前のページを取得。",
    "promotions --before @12ab34cd",
  ],
  report: [
    "[--text <本文>]",
    "本文なしで運営への報告枠を照会。--textで報告を送信。",
    "report --text '試遊の感想'",
  ],
  history: [
    "--scene <ID> [--kind <events|actions>] [--before <ID>] [--after <UUID>]",
    "旧版で保存した本人の出来事（events）や入力（actions）を読む。--kindの既定はevents。--beforeと--afterはページの境界。",
    "history --scene @12ab34cd --kind actions",
  ],
  icon: [
    "[--file <画像> | --clear]",
    "画像を表示・差し替え・解除。--fileと--clearは併用不可。",
    "icon --file portrait.png",
  ],
  "request-result": [
    "--request <要求ID>",
    "本人の同席中の受領結果、技能発展の成否とSP消費、製作テンプレートと同じ型付き変化案を使った製作の確定結果と消費SPを照会する。製作は確定後のみ。手番後も使える。",
    "request-result --request @12ab34cd",
  ],
  recover: [
    "[--request <要求ID>]",
    "本人の保存済み要求を同じIDで再送。省略時は最後の要求（search --kind self と applications を除く）。",
    "recover --request @12ab34cd",
  ],
} as const satisfies Record<string, readonly [string, string, string?]>;

const common = [
  "--instance <View ID> は人物ごとの認可・接続先・要求記録を分離する。GESTALOKA_INSTANCEでも指定できる。",
  "--profile <ファイル> は本人の保存先を明示する。--instanceとは併用できない。",
  "--full-ids は完全なUUIDを出力する。短縮IDはそのView内で再利用できる。",
  "--quote は探索・抽選などのプレイ操作を実行せず、消費SPの上限（expectedSp）と条件（chargeWhen）を返す。条件は消費なし（never）、新規抽選時（new-roll）、審査で採用したとき（review-saved）、抽選結果の保存時（draw-saved）。apply の state では、付く状態の期限の目安（stateDuration）も返す。",
  "--expected-sp <SP> は見積もりで確認した上限をプレイ操作の送信時に指定する。",
  "--help は使い方を表示する。helpと同じく接続・認可を必要としない。",
];

function usage(command: string, options: string) {
  return options ? `gestaloka ${command} ${options}` : `gestaloka ${command}`;
}

export function playerHelp(command?: string) {
  const title = "GESTALOKA プレイヤーCLI";
  if (command && !Object.hasOwn(commands, command))
    throw new Error(
      `未知のコマンドです（${command}）。gestaloka helpで一覧を確認してください`,
    );
  const lines = Object.entries(commands)
    .filter(([name]) => command === undefined || name === command)
    .map(([name, [args, description, example]]) =>
      [
        usage(name, args),
        description,
        ...(command && example ? [`実行例 ${usage(example, "")}`] : []),
      ].join("\n"),
    );
  return [title, ...lines, ["共通オプション", ...common].join("\n")].join(
    "\n\n",
  );
}

export function commandGuide() {
  return [
    "# プレイヤーCLIのコマンド一覧",
    "接続前でも `gestaloka help`、`gestaloka help <コマンド>`、`gestaloka <コマンド> --help` で使い方を確認できます。CLIの出力はJSONです。",
    ...Object.entries(commands).map(([name, [args, description, example]]) =>
      [
        `## ${name}`,
        description,
        `\`\`\`text\n${usage(name, args)}\n\`\`\``,
        ...(example ? [`実行例 \`${usage(example, "")}\``] : []),
      ].join("\n\n"),
    ),
    "## 共通オプション",
    common.map((option) => `- ${option}`).join("\n"),
    "グラフを更新する申請の形式は [世界への申請](commands.md) を参照してください。",
    "抽選器の設定と固定表の作り方は [抽選器で遊ぶ](draw.md) を参照してください。",
    "",
  ].join("\n\n");
}

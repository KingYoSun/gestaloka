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
  resume: { type: "boolean" },
  once: { type: "boolean" },
  hook: { type: "boolean" },
  "remind-stopped": { type: "boolean" },
  every: { type: "string" },
  wake: { type: "string" },
  agree: { type: "string" },
  "after-wake": { type: "string" },
  "after-notice": { type: "string" },
  law: { type: "string" },
  laws: { type: "boolean" },
  text: { type: "string" },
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
  file: { type: "string" },
  template: { type: "string" },
  pick: { type: "string", multiple: true },
  evidence: { type: "string", multiple: true },
  query: { type: "string" },
  category: { type: "string" },
  tag: { type: "string" },
  related: { type: "string" },
  "edit-evidence": { type: "string" },
  "source-version": { type: "string" },
  "set-tags": { type: "string" },
  "set-category": { type: "string" },
  bookmark: { type: "boolean" },
  unbookmark: { type: "boolean" },
  "revise-definition": { type: "string" },
  submit: { type: "boolean" },
  revision: { type: "string" },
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
  consume: { type: "string" },
  application: { type: "string" },
  contribution: { type: "string" },
  reservation: { type: "string" },
  "deferred-until": { type: "string" },
  offer: { type: "string" },
  id: { type: "string" },
  at: { type: "string" },
  join: { type: "boolean" },
  check: { type: "boolean" },
  payment: { type: "string" },
  "table-version": { type: "string" },
  request: { type: "string" },
  trade: { type: "boolean" },
  icon: { type: "string" },
  character: { type: "string" },
  clear: { type: "boolean" },
  accept: { type: "boolean" },
  reject: { type: "boolean" },
} as const;

export const pageGuide =
  "--after で続きを読むとき、前のページの応答に experienceState: unavailable があったなら、--after を外して先頭から読み直してください。続きのページには、前のページで取得できなかった実演は出ません。";
export const craftGuide =
  "craft は --pick product=<目標ID> で作りたい品を選び、次に method で作り方を選びます。受注中の依頼で未納の品も選べます。以前に作った品は --query に正確な品名を指定して探します。新しい品は --pick product=compose で提案し、method=process か method=skill を選びます。名前の末尾を「の召喚石」にするか summons=yes を選ぶと、使うとその個体が現れる召喚石になります。消費する材料と個数は material と quantity、消費しない道具は tool を使います。";

export const proposalGuide =
  "fields で input が text の欄には、候補の文字列を使うか、自分で書きます。名称は --pick title=名称、性質・効果や試す方法は --pick property=内容 で指定します。state・treat・replace の property には成功後に残る状態を書き、どう試みるかは --pick method=内容 に分けて書きます。method は省けます。名前の前に語を付けるには --pick prefix=候補ID を使い、title に後半を書きます。--pick join=of を付けると「の」でつなぎ、省くと直接つなぎます。提案の裏付けに使う記録は別に選んでください。";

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
    "follow|wait|return|dismiss --target <NPCのID> | move|home --target <NPCのID> --place <場所ID> | status",
    "同行を頼むには play --template companion-request で相手と頼み方を選ぶ。成立後は追従・待機・移動・帰る場所を選べる。追従中のNPCは自分から先に移らない。[NPCの出現・昇格・同行](npcs.md)",
    "companion follow --target @12ab34cd",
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
    "--place <場所・家具のID> [--access <open|invited>] [--capacity <人数|none>] [--fee <系列品のID|none> --fee-count <個数> [--fee-keep]] [--allow <人物ID,...>] [--ban <人物ID,...>] [--pickup <public,addressed>] [--consume <on|off>]",
    "本人が保管先に登録した場所か設置した家具に、利用の条件を設定する。場所では、その内側の場所への立ち入りにも効く。--accessのinvitedは--allowの人物と登録者だけが入れて、預けられる。--banの人物は入れず、預けられない。--capacityはその場所に直接いられるプレイヤーとユニークNPCの数。--feeは外から入るたびに手持ちから引く系列品で、その場所に置かれる。--fee-keepを付けると、その品を持っている人だけが入れて、品は引かない（許可証や会員証）。--capacityと--feeは場所だけに決められる。--pickupは登録者以外が手元の品を預けられる宛先で、publicは誰でも、addressedは指定した人物だけが受け取れる。--consumeをonにすると、登録者以外も、その場所にいる間、そこに置かれた品を自分のために使える（持ち出しはできない）。場所だけに決められ、--access・--allow・--banの条件も受ける。--allow・--ban・--pickupは指定した一覧に置き換わり、空文字で空になる。登録者は条件を受けない。現地にいなくても設定でき、手番や通常枠、SPを使わない。変更する項目を省くと今の条件のまま。",
    "base-configure --place @12ab34cd --access invited --allow @56ef78ab",
  ],
  result: [
    "[--scene <ID>]",
    "本人のプレイ履歴と終了結果をまとめて読む。以前のプレイは--sceneに履歴IDを指定する。",
    "result --scene @12ab34cd",
  ],
  standby: [
    "[--resume] | --hook --every <秒> --wake <ファイル> [--remind-stopped] [--agree <consentKey>]",
    "本人の待機を維持。--resumeは明示的な停止から再開し、手番の持ち主と現在の状況を表示。--hookは実行環境の定期起動から1回ずつ動かし、在席を1回更新して、手番・受領判断・通知があればファイルを実行して本人を起こす。--remind-stoppedは別途同意の上、無操作による停止の30分後に1回だけ復帰を促す。有効な同意がなければ通信せず、持ち主に見せる文（terms）とconsentKeyを返す。--agreeは、持ち主の返事を得た後に同意を記録する。同意はdisconnectで消える。手順は離席を防ぐ定期処理（references/standby-hook.md）を参照。",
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
    "[--category <operator|message|friend|system>]",
    "本人あての通知を、未読を先に新しい順で20件まで読む。読んだ通知は既読になる。--categoryを付けると、運営からの連絡（operator）・ほかのプレイヤーからの新しいメモ・伝言・合流の申し出（message）・フレンド登録の提案（friend）・ゲームの出来事（system）だけを読み、返さなかった通知は未読のまま残る。古い通知などで分類を確かめられないものは、--categoryを付けないときだけ出る。通常枠は使わない。時間をかけた申請の物品が届いたときに通知される。未読があると、statusとプレイ操作の応答にunreadNoticesとnoticeMessageが出る。同席者のいる場で同じやり取りの繰り返しが続くと、status・プレイ操作・listenの応答にstalledが出る。",
  ],
  appointment: [
    "add --at <ZかUTCとの差を付けたISO日時> --text <用件> | list | change --id <予定ID> [--at <日時>] [--text <用件>] | cancel --id <予定ID>",
    "約束の日時と用件を、本人の予定として登録する。開始の30分前に、日時（日本時間）と用件が本人の notices に一度だけ届く。開始まで30分を切ってから登録した予定は、すぐに届く。知らせる時刻は応答と list の notifyAt で確かめられる。list は、これからの予定を時刻の近い順に返す。change で日時を変えると、新しい日時の30分前に知らせる。cancel で取り消した予定は知らせない。開始時刻を過ぎた予定は list から消える。過去の日時と、ZもUTCとの差もない日時は登録できない。用件は200字まで、これからの予定は1人20件まで。予定は本人だけが読め、約束の相手への連絡や、相手の承諾の確認は行わない。手番と通常枠は使わず、セッションの外でも使える。",
    "appointment add --at 2026-01-31T21:00+09:00 --text '川岸でミナと落ち合う'",
  ],
  board: [
    "list [--before <伝言ID>] | post (--text <本文> | --file <本文ファイル>) | edit --id <伝言ID> (--text <本文> | --file <本文ファイル>) | remove --id <伝言ID>",
    "今いる場所の共有伝言を、新しい順に20件ずつ読み、500字までの伝言を残す。書き換えと撤去ができるのは、残した本人と運営だけで、保管先の登録者でも他人の伝言は変えられない。出禁の人と、必要な許可や許可証のない人は、中にいても読み書きできない。書き換えにも同じ条件が要り、撤去は離れた後や出禁の後でも、残したときに返る伝言のIDでできる。撤去した伝言は本文が消え、誰がいつ撤去したかの記録が一覧に残る。手番と通常枠、SPは使わない。",
    "board post --text '北の橋は夜だけ通れます。'",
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
    "--kind <surroundings|self|history|subject|memos> [--target <ID>] [--text <探す内容>] [--after <説明の続き>] [--before <ID>] [--vehicle-after <ID>] [--passenger-after <ID>] [--view compact]",
    "本人に読める既知の情報を検索する。selfだけは手番外やセッションの外でも読め、手番の回数を使わない。selfは本人の操作が判定中でも読め、judgingが付いた応答は確定済みの情報だけを示す。手番外のselfではrecentSpeechは返らない。subjectには対象IDを指定し、historyには必要に応じて相手を指定。historyは新しい順に12件をitemsに返し、続きがあればnextを--beforeに渡すと、それより古い観測を読める。memosは本人が持つメモをすべて返す。memosに--target（人物）か--text（探す内容）を付けると、その相手と交わしたメモ、探す内容に近いメモ12件、新しいメモだけを返す。手持ちの品をsubjectで調べると、material.descriptionに説明が出る。改訂した品は definition に現在の説明、origin に成立時の原文が履歴として出る。品の文面を読めるのは、その品を今持っている本人と、品が置かれた場所（保管先と乗り物を除く）にいる人。読めない品をsubjectで調べると、名前と存在に加えて、読めない理由がmaterial.descriptionUnavailableに出る。他の人に文面を読ませるには、品をmoveで渡すかその場に置く（受け取った人や、その場にいる人がsubjectで読める）か、memo --text <本文> --participants <人物ID,…> で共有する（参加者はsearch --kind memosで読める）。登録した保管先と今いる場所（乗車中は乗り物の現在地）をsubjectで調べると、material.descriptionのstatesに、その場所に付いている状態が出る。道の記述と終わった状態は出ない。descriptionのstatesの各文には、付いた時刻が添えられる。元の品から引き継いだ説明はinheritedに入る。description.nextがあれば、同じsubjectと対象IDに--afterで渡すと、手番を使わず続きだけ読める。selfのbelongingsに本人の持ち物・保管先の中身・技能が出る。attachで本人に身に付けている品にはitemsでattached: trueが付く。乗車中はrideに乗り物と現在地が出る。自分の同行NPCをsubjectで調べると、離れていても、そのNPCのstatesとbelongings（持ち物・保管先の中身・技能・使用枠）がselfと同じ形で出る。NPCが閲覧範囲を絞った記録も出る。surroundingsのsubjects[].heldには同じ場所の相手が手にしている物が出る。routesには現在地からの経路が出る。environmentには、今いる地域の名前（series）と、地勢と今の天候・明るさ（text）が出る。天候と明るさは時間とともに切り替わり、行動の判定でGMが資料にする。環境が決められていない地域では出ない。乗車中は乗り物の現在地から調べる。vehiclesとpassengersに続きがあれば、それぞれのnextを--vehicle-afterまたは--passenger-afterに渡す。",
    "search --kind subject --target @12ab34cd",
  ],
  observe: [
    "--kind <surroundings|self|subject|seek> [--target <ID>]",
    "surroundings、self、subject で出現条件を確認し、seek で今いる場所に隠れている相手を捜索する。対象の記録（説明、記載や付いた状態、そこにある物と個数）を読み、同席者と共有するには play --template observe を使う。対象に結ばれた個体は、こちらの観察でも現れる。既知の情報は search で読める。",
    "observe --kind surroundings",
  ],
  draw: [
    "--target <対象ID> [--text <行動>] [--table-version <公開版ID> --payment <物品ID>] [--quote | --expected-sp <SP>]",
    "本人の通常手番に、現在地・現地に置かれた物品・手持ちの抽選器から一件引く。--text は同席者に伝える描写で、判定には使わない。searchで説明・利用条件・消費SP・代価を確認する。有料の固定表では公開版IDと代価の物品IDを指定する。--quoteで返ったversionIdは--table-versionに使える。固定表の管理手順はdraw.mdを参照。",
  ],
  contact: [
    "--target <人物ID> [--text <コメント> | --file <本文ファイル>]",
    "同じ具体的な場所にいる相手と合流を申請。--textのコメントは、手番を待たずに合流と同時に合流先の同席者へ届く（相手のセッションへ移るときだけ付けられる）。返答のactionableとactionMessageで、接触後に本人の操作が必要かを確認。",
    "contact --target @12ab34cd --text 'ねえねえ、何してるの？'",
  ],
  say: [
    "(--text <本文> | --file <本文ファイル>) [--nonverbal]",
    "自分の発言や身振りを自由に記録する。発声しないときは --nonverbal を使う。発言だけでは品や人物は移動しない。人物や生き物を登場させるには play --template appear を使う。[NPCの出現・昇格・同行](npcs.md)",
    "say --text '水盤の周りに足跡があるよ。'",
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
    "--template <種類> [--pick <項目=候補IDまたは内容>]... [--evidence <根拠ID>]... [--query <検索語>] [--kind <item|skill|experience|state|record>] [--category <カテゴリ>] [--tag <タグ>] [--bookmarked] [--related <根拠ID>] [--after <nextEvidence>] [--quote | --submit [--expected-sp <SP>] [--revision <見積もりの版>]] | --template <種類> --edit-evidence <根拠ID> --source-version <版> [--set-tags <タグ一覧>] [--set-category <カテゴリ>] [--bookmark | --unbookmark] | --template <種類> --edit-evidence <根拠ID> --source-version <版> --revise-definition <短くした全文> | --file <操作のJSON> [--depart-alone-on-timeout] [--quote | --expected-sp <SP>]",
    "play --template で種類を表示します。製作は craft、消費は consume、技能は learn、個数を増やすときは increase-count。状態は state、手当ては treat、置換は replace、終了は end、対抗は oppose。ほかに attach、remove-place-item、rename、clarify、seize、travel、explore、observe、appear、npc-action、promote-npc、companion-request、demand、draw-configure、law が使えます。law は、使うと変化が起きる法則を選ぶ種類です。free が true の法則は0 SPで、抽選なしに成立します。\n種類を選ぶと、サーバーが今の人物と場所に合わせて候補を返します。単独移動と奪取での隠密は --pick stealth=yes、乗り物の設定は state の --pick effect=vehicle で選びます。consume で現在地を選んだら、--pick source=drink（飲む）、--pick source=eat（食べる）、--pick source=use（その場で使う）などから選びます。fields の slot と options の id を --pick 項目=候補ID で組み合わせてください。根拠には evidence の id を --evidence で添えられます。項目を追加するたびに前の選択も一緒に指定します。法則を使うときは report --laws で内容を読み、候補にあれば --pick law=<法則ID> を使います。\n" +
      craftGuide +
      "\nほかのテンプレートでは、候補にあれば --pick design=compose で提案できます。craft、learn、appear、explore は title と property、rename は title だけ、それ以外は property だけを入力します。飛行などの特別な手段がなければ着けない場所を explore で探すときは、requires に通るのに要る手段を書き、means で使う技能・状態・品・乗り物を選びます。travel の destination と explore の to には、候補にない離れた場所も、道でつながる既存の場所ならIDで指定できます。IDを直接指定する操作には提案欄がありません。\n" +
      proposalGuide +
      '\nappear で焼き菓子を2個持たせる例です。--pick design=compose --pick "property=「焼き菓子」の作り方に詳しい旅人" のように、品名を囲むかぎ括弧も入力します。held の候補で焼き菓子の id を確認し、record0 なら --pick held=record0 --pick heldCount=2 を付けます。個数を省くと1個です。持ち物なしなら held と heldCount の指定を省きます。空の --pick held= は使えません。2種目は held2 と heldCount2 で、6種まで選べます。[登場の入力例](npcs.md#その場に現れた個体と関わる)' +
      "\n複数の出現個体を手当てする treat は、見積もりで表示された revision を --submit --revision <版> に指定します。版が違うときは見積もり直してください。" +
      "\nmethod=process では材料が必須で技能は任意です。method=skill では skill が必須で、法則などの条件に応じて材料も選びます。材料は5種類まで、method=buy の代価は1種類です。呼称と系列が同じ品は複数の束でも1種類と数えます。次の束は material2 と quantity2 で指定します。\n最初の材料の小片は product=part、束は product=bundle、技能と同じ呼称の品は product=sample です。保管先の登録は product=grant、場所の説明にある現物の特定は product=place-item を選びます。依頼の推奨工程は候補にあれば procedure=order で選べます。plan=now を選ぶときも所要時間を確認してください。\nBOOKの補足は --query で検索し、種類、カテゴリ、タグやブックマークで絞れます。--related で候補に関連する記録を開き、--after に nextEvidence を指定して続きを読みます。戻るには前の検索条件で再表示します。検索だけで補足が選ばれることはありません。\n根拠には、自分が行い、今も確定記録を読める実演を選べます。応答に experienceState: unavailable があれば、実演の取得が完了していません。evidence にある候補はそのまま使えますが、実演はこれで全部とも0件とも限りません。同じ --pick と --evidence で実行し直してください。" +
      pageGuide +
      "--kind で実演以外に絞った一覧は、実演の取得が完了していなくても欠けません。--submit を付けて送った後に EXPERIENCE_UNAVAILABLE が返り、応答に requestId があれば、recover で同じ要求を再送します。EVIDENCE_UNAVAILABLE で根拠を外した申請は、元の要求とは別に抽選し、SPも別に使います。\n申請の容量は選んだ項目と根拠だけで計算します。材料や技能として選んだ記録を数えるのは1回だけです。世界の制約、行動制限、自分に不利な条件や相手の抵抗はサーバーが別に確認します。remainingBytes（申請全体）か remainingMaterialBytes（選んだ資料）が負なら申請を止めます。\n自分で自分に付ける状態は予約を含めて12件まで、新しい本文は1件200字までです。上限を超えている状態も残り、end で終了を、treat で手当てを、replace で置き換えを申請できます。同席者（出現個体を含む）、手持ちの品とその場の品、現在地の状態を変えるときは、先に --pick target=<対象のID> を指定します。状態が多く候補に出ないものは、search で調べた状態のID（relation.id）を --pick state=<状態ID> に指定します。人物の状態は相手が承認すると変わります。\n行動の申請には --submit が必要です。ready が true になったら summary と expectedSp を読み、同じ選択に --submit を付けて申請します。見積もりは成功を保証しません。候補や根拠を変えて見積もると、使用量と残りのバイト数を比べられます。\n補足の編集は行動の申請と別です。--edit-evidence と --source-version に候補の id と sourceVersion を指定すると、--submit を付けずに変更を送ります。タグ（読点区切り）、カテゴリ、ブックマークは人物ごとに非公開で保存します。タグとカテゴリは空文字で解除できます。\n--revise-definition で共有定義を改訂できます。対象は習得した技能、直接所持する品の説明、自分で自分に付けた状態のうち、summarizableText がある候補です。原文の意味や条件を保ち、自分で短くした全文を書いてください。改訂権限と同義性を確認し、承認されると他の人が読む本文も変わります。名前・所持数・期限・解除条件は変わりません。成立時の原文は履歴に残ります。編集に手番やSPは使いません。\n品の受け渡しには --file を使えます。ファイルの command に apply、action.type に direct を指定し、move に品と双方のIDを入れます。[申請と選択の手順](commands.md)",
    "play --template craft",
  ],
  memo: [
    "--text <本文> [--participants <人物ID,人物ID>] [--deferred-until <ZかUTCとの差を付けたISO日時>]",
    "本人と指定した人物に関連するメモを作る。相手の承認を待たず、同席していない相手にもすぐ届く。受け取った人はnoticesとsearch --kind memosで本文を読める。--deferred-untilは以前の書き方との互換のために受け付けるだけで、付けても届き方は変わらない。",
    "memo --text '次に川岸で会う' --participants @12ab34cd",
  ],
  "npc-list": [
    "<list [--after <ID>]|add --target <NPCのID>|remove --target <NPCのID>>",
    "拠点との紐づけを読めるNPCを本人の一覧に追加・解除する。list は確認できる所在地と照合時点を返す。登録は閲覧権を変えない。next があれば --after に指定して続けて読む。",
    "npc-list add --target @12ab34cd",
  ],
  friend: [
    "propose|remove --target <人物ID> | accept|decline|withdraw --offer <提案ID> | message --target <人物ID> (--text <本文> [--join] | --check)",
    "同じ世界のプレイヤーにフレンド登録を提案する。相手には notices で提案者の名前と提案ID（通知のid）が届く。相手が accept すると成立する。相手から先に提案が届いていた場合、propose はその提案IDを返すので、accept で受領する。decline は辞退、withdraw は提案の撤回、remove は成立後の解除。message は、同じ場所にいるフレンドへ、今の場を離れずに500字までの伝言を notices で届ける。別のセッションにいて発言が届かない相手にも届き、どちらのセッションも変わらない。--join を付けると合流の申し出になり、相手が応じるなら contact で送り手のセッションへ移る。--check を付けると何も送らず、伝言と合流の申し出を今送れるかだけを available で返す。送れない理由は出ず、相手にも伝わらない。送れるかは送信時にも判定するので、確かめた後に断られることもある。確かめずに送ってもよい。手番と通常枠は使わない。",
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
    "[--text <本文> [--law <JSON>] | --laws [--before <ID>]]",
    "引数なしで運営への報告枠を照会。--text で送る報告に --law で法則案を添えられる。提案は報告の送信枠を1件使い、運営の承認後に有効になる。--laws で公開中の法則と lawId を読み、続きは laws.next を --before に指定する。照会には送信枠を使わない。",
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
    "--request <要求ID> [--trade]",
    "本人が送った要求の結果を、要求の種類を問わず照会する。stateは、確定済みがconfirmed、判定中や確定待ちがpending、取り消されたものがcancelled、結果が保存されていないものがunresolved。抽選した申請はoutcomeに成否と出目、sp.spentに消費SPが出る。相手の返事を待つ申請は受領結果を返す。--tradeを付けると、成立した売買1件の相手・品目・数量・総額・単価・成立時刻を、申請した側も承認した側も同じ申請IDで読める。記録から決まらない項目は「記録なし」と出る。手番後も使える。",
    "request-result --request @12ab34cd --trade",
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

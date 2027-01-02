# API・ワーカーの運用記録形式

[#1865](https://github.com/KingYoSun/gestaloka/issues/1865) が記録を書き、[#1866](https://github.com/KingYoSun/gestaloka/issues/1866) が同じ形式を読み取る。項目と分類の共有定義は [runtime-log-format.mjs](runtime-log-format.mjs) に置く。

## 異常の記録と監視用の控え

- 異常の記録は `at`、`world`、`service`、`revision`、`operation`、`classification`、`code` の7項目を持つ。`world` はサーバーが解決した世界の UUID または `unknown`。`operation` と `code` は発生元で定めた値を使い、コードがない場合は `null`。想定内の拒否では異常を記録しない。
- ファイルの1行は UTF-8 の JSON `{savedAt, entry}` と改行。`at` は発生時刻、`savedAt` は収集側が保存する際に付けた時刻。どちらもミリ秒つき UTC。異常の集約には `entry.at`、正常に読み取れる間の初報期限には閾値に達した記録の `savedAt`、監視再開時には読取時刻を使う。運用照会が返す異常の記録は `entry` の項目に限る。
- `monitor` の控えは `start`、`stop`、`heartbeat`、`dropped`、`deleted`、`planned_stop_start`、`planned_stop_end`。稼働元は `source.slot` と `source.generation` の組み合わせ。`stop` は正常停止時だけに残す。強制終了は後続の起動または稼働の途絶から判定できる。
- 計画停止の開始と終了は同じ `id` で対応づける。開始には `slots`、`at`、`plannedUntil` がある。対象枠の停止または停止前の最後の稼働の控えが、計画開始時刻以上かつ実際の終了と予定終了の早い方より前なら、次の起動が区間の直後でも異常な再起動に数えない。実際の終了がない時は予定終了を使い、終了から3分たっても復帰しなければ途絶を判定する。控えの項目は運用照会や通知に出さない。
- `dropped` は発生時刻の範囲と計測できた破棄件数を持つ。`deleted` は削除したストリーム・区間番号・区間末尾のバイト位置と発生時刻の範囲を持つ。時刻の範囲は `from <= at < until`。監視の控え自体が失われて区間の詳細を追えない場合は、読み取り位置の欠けを監視欠測と扱う。

## 保存順の読み取り位置

異常の記録は `<world>/<service>` ごと、監視用の控えは `monitor` に分ける。各ストリームで整数の区間番号を1から昇順に割り当て、ファイル名を `<segment>.jsonl` とする。同じ保存領域の世代では区間番号を再利用しない。時刻の順序とは独立して、保存順で読み取る。

保存ルート直下の `generation` に保存領域の世代 UUID を1行で置く。各ストリームの `index.json` は `{lastSegment, segments}` の形とし、`lastSegment` は削除済みを含めた最新の区間番号（初期値0）。`segments` には残っている区間の `{id, bytes, from, until}` を番号順に置く。`bytes` は読み取れる確定済みの末尾で、`from` と `until` は区間の時刻範囲を表す。

読み取り位置はストリームごとに `{generation, segment, offset}` を持つ。`generation` は保存領域を作る際に採番する UUID で、通常のコンテナや収集の再起動では引き継ぐ。`segment` は区間番号、`offset` はその区間で最後に読めた改行の直後の UTF-8 バイト位置。集約状態と読み取り位置は同時に確定する。次回はその位置から読み、末尾の書込途中の行では位置を進めない。

保存領域の世代が変わった場合や、未読部分を含む区間が失われた場合は監視欠測。読めたところまでの位置と保存側の区間末尾・削除の控えを比較し、読み切った後に削除された区間は件数に含め直さない。消失範囲が確定しない場合も、観測済みの0件には扱わない。

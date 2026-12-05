# ADR-140 プレイヤー向けドキュメントをStarlightのサイトで公開する

状態は実装済み。Issue #967 と、2026-12-05のユーザー判断（対象はプレイヤー向けのみ、公開先は `play.<ドメイン>/docs/`、旧目次は転送して削除、「困ったとき」を新たに書く）を記録する。

## 問題

プレイヤー向けガイドは、CLIに同梱するMarkdownを、APIが `text/markdown` のまま返していた。目次だけがHTMLだったので、人間はガイドを開くと生のMarkdownを読むことになり、全文検索もなかった。AIは生のMarkdownを読めるが、全体を一度に読む入口がなかった。

## 決定

- **原稿はCLIに同梱するガイドのままにする。** `apps/docs` のStarlightは `packages/player-cli/skills/gestaloka-player` の `SKILL.md` と `references/*.md` を直接読む。見出し（`#`）をページの題にし、ガイド間の `*.md` へのリンクをサイトのページへ置き換える。リンク先のガイドがなければビルドを止める。
- **サイドバーは全ガイドを1回ずつ載せる。** サイドバーとガイドの一覧が食い違えばビルドを止める。
- **参加方法をサイトの最初のページにする。** `/docs/` はAPIが返し、旧目次と同じく、参加案内の運営情報の行を配置ごとの運営者・窓口・バックアップ保存期限に置き換える。ほかのページと検索索引は、Caddyが静的ファイルとして返す。
- **AI向けには `/docs/llms.txt`・`/docs/llms-full.txt`・`/docs/llms-small.txt` を出す。** `/llms.txt` は `/docs/llms.txt` へ転送する。検索エンジン向けには、Starlightが出す `/docs/sitemap-index.xml` と、APIが返す一般公開の作品の `/sitemap.xml` を `/robots.txt` の `Sitemap:` 行で示す。作品はサイトマップ1ファイルの上限の5万件までとし、超えたら更新の新しいものを載せる（2026-12-05のユーザー判断）。全文検索はPagefindで、ページの言語を日本語にする。
- **旧目次 `/api/player-cli/` は `/docs/` へ308で転送する。** CLIが読む生のMarkdown（`/api/player-cli/<ガイド>`、`/api/player-cli/docs/<版>/<ガイド>`）は変えない。
- **「困ったとき」は `references/troubleshooting.md` としてCLIに同梱する。** 状況ごとに対処と詳しいガイドへのリンクを置き、コードの全一覧はダイスの判定のガイドに残す。

## 検証

| 場面                             | 確認                                                     |
| -------------------------------- | -------------------------------------------------------- |
| リンク切れ、サイドバーの載せ漏れ | `pnpm --filter @gestaloka/docs build` が止まる           |
| 旧目次の転送、運営情報の差し込み | 結合試験 `tests/integration/player-distribution.test.ts` |
| 同梱した全ガイドのサイドバー掲載 | 同上。配布物のガイドごとに `/docs/` のリンクを確かめる   |
| Caddy経由の `/docs/` と運営情報  | 隔離環境の復旧試験 `tests/production/verify.mjs`         |

## 影響

- プレイヤー向けドキュメントの入口が `https://play.<ドメイン>/docs/` に変わる。旧URLは転送する。
- CLIの配布物にガイドが1件増えるため、CLIの版を4.24.1とする。
- 本番の反映ではCaddyのイメージも作り直す（`build api caddy`）。

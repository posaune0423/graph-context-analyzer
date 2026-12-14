<div align="center">

<h1><img src="assets/title.png" width="700" alt="Graph Context Analyzer" /></h1>

<p align="center">
<a href="https://jsr.io/@posaune0423/gta"><img src="https://jsr.io/badges/@posaune0423/gta" alt="JSR version" /></a>
<a href="https://jsr.io/@posaune0423/gta/score"><img src="https://jsr.io/badges/@posaune0423/gta/score" alt="JSR score" /></a>
<a href="https://www.npmjs.com/package/@posaune0423/gta"><img src="https://img.shields.io/npm/v/@posaune0423/gta" alt="npm version" /></a>
<a href="https://www.npmjs.com/package/@posaune0423/gta"><img src="https://img.shields.io/npm/dm/@posaune0423/gta" alt="Monthly npm downloads" /></a>
<a href="https://github.com/posaune0423/graph-context-analyzer/actions/workflows/ci.yml"><img src="https://github.com/posaune0423/graph-context-analyzer/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
<a href="../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT" /></a>
</p>

**エージェントのコンテキストの内訳とセッション間のつながりを、1 枚のボードで確認できます。**

<img src="demo.gif" width="700" alt="合成データをアカウントで絞り込み、ボードを拡大・移動してターンのコンテキスト内訳を確認するデモ" />

[English](../README.md)

</div>

`gta`
は手元のエージェントの会話を読み込み、セッション、ターン、メッセージをブラウザーに表示します。デモには合成データを使っています。

## クイックスタート

Node.js 24 以降で、次のコマンドを実行します。

```sh
npx @posaune0423/gta@latest
```

ブラウザーが自動で開き、直近 7 日間のセッションが表示されます。開かない場合はターミナルに表示された URL を開いてください。
起動中はカレンダーで別の日付に移動できます。終了するには Ctrl+C を押します。

## 対応データソース

| ソース                                            | 読み込むデータ                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Claude Code                                       | 手元のプロジェクトとサブエージェントの会話ログ                                       |
| Codex                                             | 手元のセッションログとアーカイブ                                                     |
| Orca                                              | セッション情報、オーケストレーションの依頼とメッセージ、ジャーナルに記録されたターン |
| Antigravity、OpenCode、Cursor、GitHub Copilot CLI | Orca が記録したセッションとターン                                                    |

保存先、プロファイルの検出方法、グラフのつながりについては、[データソース](sources.md)を参照してください。

## インストール

### グローバルインストールせずに実行する

次のうち、普段使っているコマンドを 1 つ選んでください。npm、Bun、pnpm 経由では Node.js 24 以降、JSR 経由では Deno 2.9 以降を使います。

| ツール     | コマンド                           |
| ---------- | ---------------------------------- |
| npm        | `npx @posaune0423/gta@latest`      |
| Bun        | `bunx @posaune0423/gta@latest`     |
| pnpm       | `pnpm dlx @posaune0423/gta@latest` |
| Deno (JSR) | `deno run -A jsr:@posaune0423/gta` |

### `gta` コマンドをインストールする

以降は `gta` と入力するだけで起動できます。次のどちらかを選んでください。

| ツール     | コマンド                                         |
| ---------- | ------------------------------------------------ |
| npm        | `npm install -g @posaune0423/gta`                |
| Deno (JSR) | `deno install -g -A -n gta jsr:@posaune0423/gta` |

JSR 版はボードの描画時に、そのバージョンに対応するファイルを取得します。公開直後のバージョンは、
Deno の[依存パッケージの最小公開経過時間](https://docs.deno.com/go/minimum-dependency-age)の設定によって利用できる時期が変わります。公開直後に試すには npm 版を使ってください。

### ソースから

```sh
git clone https://github.com/posaune0423/graph-context-analyzer.git
cd graph-context-analyzer
deno install --global --allow-all --config deno.json --name gta ./src/cli.ts
```

必要に応じて、インストール時に表示される Deno の bin ディレクトリを `PATH`
に追加してください。インストールしたコマンドはクローン先を参照します。

## 使い方

クイックスタートと同じコマンドの末尾に、用途に応じて引数を追加します。
グローバルインストールした場合は、`npx @posaune0423/gta@latest` を `gta` に置き換えてください。

```sh
# 直近 12 時間のセッションをブラウザーで開く
npx @posaune0423/gta@latest --last 12h

# Codex は既定アカウントに絞り、ほかのプロバイダーも表示する
npx @posaune0423/gta@latest serve --account codex:default

# 直近 2 日分を HTML と JSON に書き出す
npx @posaune0423/gta@latest build --last 2d --out board.html --json graph.json
```

- `gta` と `gta serve` は、手元のマシンからだけアクセスできるサーバーを起動します。サーバーだけ起動する場合は `gta --no-open` または `gta serve` を使います。
  `gta serve --open` でブラウザーも開けます。`--port` でポートを指定できます。
- `serve` と `build` では、`--last` に分（`m`）、時間（`h`）、日（`d`）を指定するか、`--from` と `--to`
  で期間を指定できます。日付はローカル時刻で扱います。`--to` に日付だけを渡すと、その日の終わりまでを含みます。
- `gta build` は指定した期間を単体で開ける HTML に書き出します。`--out` で HTML の保存先を指定し、`--json`
  でグラフも書き出せます。書き出したファイルやスクリーンショットには実際の会話やツールの結果が含まれるため、手元で扱ってください。
- `--account` は複数回指定できます。アカウントチップのツールチップかボードの URL から ID
  をコピーしてください。指定したプロバイダー内でアカウントが絞り込まれます。
- `--claude-home` と `--codex-home` でプロファイルを追加し、`--account-config`
  で表示名を設定できます。別の保存先を使うには、`--orca-dir`、`--claude-dir`、`--codex-dir` を指定してください。

すべてのフラグは `gta serve --help` または `gta build --help` で確認できます。

## 機能

| 機能                   | 確認できること                                                           |
| ---------------------- | ------------------------------------------------------------------------ |
| セッション間のつながり | カードがセッション、行がターン、線が依頼やエージェント間の報告です。     |
| コンテキストの内訳     | プロンプト、過去のターン、指示、スキル、ツールとその結果を確認できます。 |
| 絞り込み               | 日付、プロバイダー、アカウントで表示範囲を絞れます。                     |
| ローカル表示と書き出し | ブラウザーで表示するか、単体で開ける HTML ファイルに書き出せます。       |

ターミナルで使った Claude Code や Codex の会話をスマホで見るには、PC で `gta build --last 24h --out board.html` を実行し、
ファイルをスマホに転送します。JavaScript が動くブラウザーで開くと、ピンチで指の中点を中心に拡大・縮小できます。
カードの上でも、2本指をそろえて動かすとボード全体が移動します。スマホでは各カードに先頭の5ターンを表示します。
カードの最終行をタップすると残りのターンを展開できます。ターンをタップすると、ボードの下部でコンテキストを読めます。
左上の **Graph context** をタップすると、フィルターと凡例を開閉できます。スマホでは最初は閉じています。

背景をドラッグすると移動し、スクロールやピンチで拡大縮小できます。`F`
で全体を表示できます。カード、ターン、線を選ぶと詳細が開き、`Esc` で閉じます。

`/` を押すと、表示中のセッション名、サブタイトル、ID、各ターンのプロンプトのプレビューを検索できます。
一致したカードと行が強調されます。`↑` と `↓` で候補を選び、`Enter` で詳細を開きます。
検索欄の横で **Oldest first**（古い順）か **Newest first**（新しい順）を選ぶと、セッションの開始時刻順に
カードが左上から右へ並び、行末で下に折り返します。各カードの上に開始時刻が表示されます。
期間を絞った場合は、その期間に含まれる最初のターンの開始時刻を使います。
縮小すると左側に時間軸が現れ、目盛りのある行の先頭時刻を確認できます。カードの間隔は経過時間を表しません。
**Graph layout** で接続関係に沿った配置に戻せます。

推定値には `≈` が付きます。プロバイダーの実測値があるときは合計を表示し、内訳を特定できない分を `unattributed`
と表示します。

## ドキュメント

- [データソースとグラフの構成](sources.md)
- [コントリビューションガイド](../CONTRIBUTING.md)
- [リリースガイド](releasing.md)
- [セキュリティポリシー](../SECURITY.md)

## 開発

開発環境のセットアップは[コントリビューションガイド](../CONTRIBUTING.md)を参照してください。

```sh
deno task gta --help
deno task check
```

## スター履歴

[![スター履歴のグラフ](https://api.star-history.com/chart?repos=posaune0423/graph-context-analyzer&type=date)](https://www.star-history.com/?repos=posaune0423%2Fgraph-context-analyzer&type=date)

## ライセンス

ソースコードは [MIT ライセンス](../LICENSE)で提供しています。各プロバイダーのロゴはそれぞれの権利者に帰属します。

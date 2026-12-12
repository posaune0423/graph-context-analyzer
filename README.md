# graph-context-analyzer (gta)

指定した期間に手元で動いたエージェントの会話を、ズームできる 1 枚のボードに描く CLI です。対象は Orca のチャット、bot、worker、Claude Code と Codex の subagent、Antigravity、OpenCode です。

- カードが session、行が turn です。各 turn には context の内訳（system prompt、AGENTS.md / CLAUDE.md、skill、tool、MCP、memory、tool の結果など）を帯で表示します。
- 線は session 同士のやり取りです。dispatch、worker の報告、質問、handoff、status、subagent とその戻りを描きます。

## インストール

Requires Deno 2.9 or later.

```bash
git clone git@github.com:posaune0423/graph-context-analyzer.git
cd graph-context-analyzer
deno task gta --help
```

After the packages are published, you can run the CLI without cloning the repository.

```bash
deno run -A jsr:@posaune0423/gta --help
npm exec --package graph-context-analyzer -- gta --help  # Node.js 24+
```

The JSR CLI loads its versioned board assets from JSR when it renders.

## 使い方

Run the examples as `deno task gta …` from this checkout.

```bash
gta --open                        # 直近 24 時間でボードを開く（gta serve と同じ）
gta --from 2026-12-11 --open      # 最初の表示をその日から今までにする
gta build --last 6h --open        # 1 つの HTML ファイルに書き出す
gta build --from "2026-12-10 09:00" --to 2026-12-10 --out /tmp/board.html --json /tmp/graph.json
```

- `gta serve` は `http://127.0.0.1:4823/` で待ち受けます（`--port` で変更可。使用中なら空いているポートを使います）。ヘッダーのカレンダーで期間を選ぶたびに集め直すので、ボードを開いている間は動かしたままにしてください。
- `gta build` は `~/.cache/graph-context-analyzer/<from>_<to>.html` に書き出し、件数と警告とパスを表示します。書き出したファイルのカレンダーは、集めた範囲の中でしか絞り込めません。
- 時刻はローカル時刻です。`--to` に日付だけを渡すとその日の終わりまでになります。範囲を指定しなければ直近 24 時間です。
- 読み込み元を変える `--orca-dir`、`--claude-dir`、`--codex-dir`、`--bots-dir`、`--orca-app` は `gta serve --help` と `gta build --help` に載っています。

ボードには会話の本文、プロンプト、tool の出力が入ります。手元で見るだけにして、公開やアップロードはしないでください。`gta build` の出力は所有者だけが読める権限（0600）で書きます。

## ボードの見方

- 背景をドラッグすると移動、カードをドラッグするとカードを動かせます。ホイールかピンチでズーム、`f` かダブルクリックで全体を表示します。
- ヘッダーで期間（カレンダー）と provider を絞り込めます。provider を ⌥-click するとその provider だけを表示します。
- カード、turn、線をクリックすると詳細を表示し、`Esc` で閉じます。
- 帯は、session の土台の context、それまでの turn、その turn で増えた分の順に並びます。`≈` は推定値で、usage の数値は実測です。差は「unattributed」として表示します。

読み込み元、context の分解ルール、宛先と session の対応は [docs/sources.md](docs/sources.md) にあります。Antigravity と OpenCode の turn は Orca の journal から読むため、usage と tool 呼び出しはありますが、土台の context の内訳はありません。期間外の相手とのメッセージは線を引かず、警告の件数に含めます。

## 開発

```bash
deno task check
just test
deno publish --dry-run
deno task npm:check  # Requires Node.js 24+
```

- 収集側（`src/lib/`）とボード（`src/board/`）が共有するグラフの形は `src/lib/contract.ts` です。
- `src/lib/render.ts` bundles `src/board/` into a single HTML file with esbuild.

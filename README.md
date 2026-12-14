<div align="center">

<h1><img src="https://raw.githubusercontent.com/posaune0423/graph-context-analyzer/main/docs/assets/title.png" width="700" alt="Graph Context Analyzer" /></h1>

<p align="center">
<a href="https://jsr.io/@posaune0423/gta"><img src="https://jsr.io/badges/@posaune0423/gta" alt="JSR version" /></a>
<a href="https://jsr.io/@posaune0423/gta/score"><img src="https://jsr.io/badges/@posaune0423/gta/score" alt="JSR score" /></a>
<a href="https://www.npmjs.com/package/@posaune0423/gta"><img src="https://img.shields.io/npm/v/@posaune0423/gta" alt="npm version" /></a>
<a href="https://www.npmjs.com/package/@posaune0423/gta"><img src="https://img.shields.io/npm/dm/@posaune0423/gta" alt="Monthly npm downloads" /></a>
<a href="https://github.com/posaune0423/graph-context-analyzer/actions/workflows/ci.yml"><img src="https://github.com/posaune0423/graph-context-analyzer/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT" /></a>
</p>

**See what went into your coding agents' context and how their sessions connect.**

<img src="https://raw.githubusercontent.com/posaune0423/graph-context-analyzer/main/docs/demo.gif" width="700" alt="The gta board filters synthetic sessions by account, then zooms, pans, and opens a turn's context breakdown" />

[日本語](https://github.com/posaune0423/graph-context-analyzer/blob/main/docs/README.ja.md)

</div>

`gta` reads local agent transcripts and shows sessions, turns, and messages on an interactive board. The demo uses
synthetic data.

## Quick start

With Node.js 24 or later, run:

```sh
npx @posaune0423/gta@latest
```

Your browser opens the live board for the last 7 days. If it does not open, use the URL printed in your terminal.
Keep the command running to browse other dates. Press Ctrl+C to stop.

## Supported sources

| Source                                            | What gta reads                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------------- |
| Claude Code                                       | Local project and subagent transcripts                                    |
| Codex                                             | Local session and archived rollout transcripts                            |
| Orca                                              | Session records, orchestration dispatches and messages, and journal turns |
| Antigravity, OpenCode, Cursor, GitHub Copilot CLI | Sessions and turns recorded by Orca                                       |

See [where the board's data comes from](docs/sources.md) for paths, profile detection, and how events map to graph
edges.

## Installation

### Run without installing globally

Choose one command. The npm, Bun, and pnpm runners use Node.js 24 or later. The JSR command uses Deno 2.9 or later.

| Runner     | Command                            |
| ---------- | ---------------------------------- |
| npm        | `npx @posaune0423/gta@latest`      |
| Bun        | `bunx @posaune0423/gta@latest`     |
| pnpm       | `pnpm dlx @posaune0423/gta@latest` |
| Deno (JSR) | `deno run -A jsr:@posaune0423/gta` |

### Install the `gta` command

To run `gta` directly, choose one installer:

| Installer  | Command                                          |
| ---------- | ------------------------------------------------ |
| npm        | `npm install -g @posaune0423/gta`                |
| Deno (JSR) | `deno install -g -A -n gta jsr:@posaune0423/gta` |

The JSR build fetches versioned assets when rendering the board. Deno's
[minimum dependency age](https://docs.deno.com/go/minimum-dependency-age) can delay access to a new release. If Deno reports that the release is too new, use the npm command above.

### From source

```sh
git clone https://github.com/posaune0423/graph-context-analyzer.git
cd graph-context-analyzer
deno install --global --allow-all --config deno.json --name gta ./src/cli.ts
```

If needed, add the Deno bin directory printed during installation to your `PATH`. Keep the checkout in place for the
installed command.

## Usage

Append the command and flags to the same runner you used above. With a global install, replace
`npx @posaune0423/gta@latest` with `gta`.

```sh
# Open the last 12 hours in your browser
npx @posaune0423/gta@latest --last 12h

# Show the default Codex account alongside sessions from other providers
npx @posaune0423/gta@latest serve --account codex:default

# Export the last two days as HTML and JSON
npx @posaune0423/gta@latest build --last 2d --out board.html --json graph.json
```

- `gta` runs the same loopback-only server as `gta serve`. Use `gta --no-open` or `gta serve` to start only the server.
  Use `gta serve --open` to launch your browser and `--port` to choose a port. The first view shows discovered sessions as candidate cards while the full range is analyzed. Select a candidate
  to load its details while the rest of the graph continues to load.
- `gta serve` and `gta build` accept `--last` with minutes (`m`), hours (`h`), or days (`d`), or a range set with
  `--from` and `--to`. Dates use local time. A date passed to `--to` includes that entire day.
- `gta build` exports one range as standalone HTML. Use `--out` to choose the HTML path and `--json` for an additional
  graph export. Keep exports and screenshots private because they can contain original prompts, replies, and tool
  output.
- Repeat `--account` to select multiple accounts. Copy an ID from the account chip tooltip or board URL. Each selection
  applies only within its provider.
- Use `--claude-home` or `--codex-home` to add profiles and `--account-config` to assign display names. Use
  `--orca-dir`, `--claude-dir`, or `--codex-dir` to point gta at other local stores.

Run `gta serve --help` or `gta build --help` for the full flag list.

## Features

| Feature                | What you can see                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------- |
| Session graph          | Sessions as cards, turns as rows, and dispatches, subagent results, and handoffs as edges               |
| Context breakdown      | Prompts, prior turns, instructions, skills, tools, and tool results, with measured usage when available |
| Session filters        | Narrow the board by date, provider, or account                                                          |
| Local board and export | A loopback-only browser app or a self-contained HTML file                                               |

To view local Claude Code or Codex sessions on your phone, run `gta build --last 24h --out board.html` on your
computer and transfer the file to your phone. Open it in a browser that runs JavaScript. Pinch to zoom around your
fingers or slide two fingers together to pan, even over a card. On narrow screens, each card shows the first five
turns. Expand the last row to see the rest, or tap a turn to read its context below the graph.
Tap **Graph context** to show or hide the filters and legend. They start collapsed on narrow screens.

Drag the background to pan and scroll or pinch to zoom. Press `F` to fit the board. Select a card, turn, or edge to
inspect it and press `Esc` to close the panel.

Press `/` to search session titles, subtitles, IDs, and turn prompt previews in the current view.
The board highlights matching cards and rows. Use `↑` and `↓` to pick a result, then press `Enter` to open it.
Choose **Oldest first** or **Newest first** beside the search box to arrange cards by session start time.
When a date filter trims a session, the first turn included in the selected period sets its start time.
Follow the timestamps above the cards from left to right, then down to the next row. When you zoom out, the
axis on the left shows the first start time of each labeled row. Card spacing does not represent elapsed time.
Choose **Graph layout** to group connected sessions again.

The board marks estimates with `≈`. When a provider records usage, gta shows the measured total and labels any portion
it cannot explain as `unattributed`.

## Documentation

- [Guide for coding agents](llm.txt)
- [Data sources and graph mapping](docs/sources.md)
- [Contribution guide](https://github.com/posaune0423/graph-context-analyzer/blob/main/CONTRIBUTING.md)
- [Release guide](https://github.com/posaune0423/graph-context-analyzer/blob/main/docs/releasing.md)
- [Security policy](https://github.com/posaune0423/graph-context-analyzer/blob/main/SECURITY.md)

## Development

Follow the [contribution guide](https://github.com/posaune0423/graph-context-analyzer/blob/main/CONTRIBUTING.md) to set
up the checkout.

```sh
deno task gta --help
deno task check
```

## Star history

[![Star history chart](https://api.star-history.com/chart?repos=posaune0423/graph-context-analyzer&type=date)](https://www.star-history.com/?repos=posaune0423%2Fgraph-context-analyzer&type=date)

## License

The source code uses the [MIT License](LICENSE). Provider marks belong to their respective owners.

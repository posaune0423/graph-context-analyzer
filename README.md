<div align="center">

<h1><img src="docs/assets/title.png" width="700" alt="Graph Context Analyzer" /></h1>

**See where your coding agents spent their context and how they worked together.**

<img src="docs/demo.gif" width="700" alt="The gta board filters synthetic sessions by account, then zooms, pans, and opens a turn's context breakdown" />

[![CI](https://github.com/posaune0423/graph-context-analyzer/actions/workflows/ci.yml/badge.svg)](https://github.com/posaune0423/graph-context-analyzer/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[日本語](docs/README.ja.md)

</div>

`gta` reads local agent transcripts and shows sessions, turns, and messages on one interactive board. The demo uses
synthetic sessions.

## Features

| Feature                | What you can see                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------- |
| Session graph          | Sessions as cards, turns as rows, and dispatches, subagent results, and handoffs as edges               |
| Context breakdown      | Prompts, prior turns, instructions, skills, tools, and tool results, with measured usage when available |
| Session filters        | Narrow the board by date, provider, or account                                                          |
| Local board and export | A loopback-only browser app or a self-contained HTML file                                               |

## Quick start

Once the packages are published, install from JSR with [Deno 2.9 or later](https://deno.com/).

```sh
deno install -g -A -n gta jsr:@posaune0423/gta
```

The JSR package downloads its versioned board assets when gta first renders the board.

With Node.js 24 or later, install from npm or run the CLI without a global install.

```sh
npm i -g @posaune0423/gta
npx @posaune0423/gta --help
```

To install from a checkout with Deno, run:

```sh
git clone https://github.com/posaune0423/graph-context-analyzer.git
cd graph-context-analyzer
deno install --global --allow-all --config deno.json --name gta ./src/cli.ts
```

Deno prints the path to its bin directory during installation. Add it to your `PATH` if needed. Keep the checkout in
place for the installed command.

```sh
gta --open
gta build --last 6h --out board.html
```

`gta --open` opens the last 24 hours in your browser. Keep the command running to fetch other dates from the board.

`gta build` writes one time range to an owner-only HTML file. Keep exports and screenshots private. The board includes
original prompts, replies, and tool output.

## Usage

```sh
gta                                  # Serve the board at http://127.0.0.1:4823/
gta --last 12h --open                 # Open the last 12 hours
gta --from 2026-12-10 --to 2026-12-11  # Use local dates
gta build --last 2d --out board.html --json graph.json
gta serve --help
gta build --help
```

A date passed to `--to` includes the entire local day. Use `--port` to choose another port. Source flags such as
`--orca-dir`, `--claude-dir`, and `--codex-dir` let you point gta at other local stores.

| Action                    | Control                                                      |
| ------------------------- | ------------------------------------------------------------ |
| Pan or move a card        | Drag the background or a card                                |
| Zoom or fit the board     | Scroll, pinch, or press `F` to fit                           |
| Filter sessions           | Use the calendar, provider toggles, or the **Accounts** menu |
| Inspect a turn or message | Select a card, turn, or edge. Press `Esc` to close the panel |

Cards and the detail panel mark estimates with `≈`. When a provider records usage, gta shows the measured total and
labels the portion it cannot explain as `unattributed`.

For multiple Claude Code or Codex profiles, pass additional homes with `--claude-home` or `--codex-home`. Use
`--account-config` to assign display names. To start with an account filter, copy an ID from the account chip tooltip or
the board URL and pass it with `--account`. Each account filter applies within its provider.

## Sources

Read [where the board's data comes from](docs/sources.md) for supported providers, source locations, and how the graph
connects sessions and messages. Use synthetic data for tests and pull requests.

## Contributing

Run `deno task check` before sending a pull request. To run gta from the checkout, use `deno task gta --help`.

Verify release packaging with `deno publish --dry-run` and `deno task npm:check`. The npm check requires Node.js 24 or
later.

## License

The source code uses the [MIT License](LICENSE). Provider marks belong to their respective owners.

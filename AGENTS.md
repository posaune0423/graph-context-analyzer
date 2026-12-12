# Checks

- Run `deno task check` or `just check` before opening a PR. These run formatting, lint, type checks, and tests, as CI does.
- Run `deno task test` or `just test` for tests. Apply formatting with `deno fmt` or `just fmt`.
- Run `deno task gta --help` to discover CLI commands. Use `deno publish --dry-run` and `deno task npm:check` when changing packaging.

# Repo Rules

- The board renders real conversation text. Keep real board output, screenshots, and log data out of PRs, commits, and tests. Put only synthetic data in `tests/fixtures/` and use it for tests and PR evidence.

# Layout

- `src/cli.ts` is the CLI entry point. `src/commands/` implements `build` and `serve`.
- `src/lib/contract.ts` defines agents, sessions, context, and graph edges shared with the board.
- `src/adapters/` reads local history. `src/application/` assembles and filters the graph from normalized histories.
- `src/server/` serves the board, graph JSON, and transcript text. `src/board/data.ts` owns browser requests and caching.
- `src/lib/accounts.ts` resolves account homes and labels. `src/lib/account-filter.ts` shares filtering rules between the CLI and board.
- `src/board/` contains the browser UI. `tests/` contains collector and board tests.

# Docs

- [README.md](README.md) describes installation and CLI usage.
- [docs/sources.md](docs/sources.md) explains transcript sources and how they map to the graph.

# Checks

- Run `deno task check` or `just check` before opening a PR. These run formatting, lint, type checks, and tests, as CI does.
- Run `deno task test` or `just test` for tests. Apply formatting with `deno fmt` or `just fmt`.
- Run `deno task gta --help` to discover CLI commands. Use `deno task jsr:check` and `deno task npm:check` when changing packaging.

# Repo Rules

- The board renders real conversation text. Keep real board output, screenshots, and log data out of PRs, commits, and tests. Put only synthetic data in `tests/fixtures/` and use it for tests and PR evidence.

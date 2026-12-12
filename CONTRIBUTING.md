# Contributing

Use Deno 2.9 or later. From your checkout, install dependencies and set up the Lefthook Git hooks.

```sh
deno install
deno task hooks:install
```

## Run gta and the checks

```sh
deno task gta --help
deno task check
```

Pass any gta command and flags after `deno task gta`. The `check` task runs formatting checks, lint, type checks, and
tests. Run `deno task test` to run the tests on their own. TypeScript tests in `tests/` cover the collectors, account
handling, and the board. Use only synthetic data in `tests/fixtures/`.

Never attach real transcripts, board exports, or screenshots of real data to an issue or pull request. Use the synthetic
fixtures to reproduce bugs and capture screenshots.

## Open a pull request

1. Create a branch from `main` and run `deno task check` before you push.
2. Use Conventional Commits, for example `fix(serve): handle an invalid port`. `git-cliff` uses the commit messages to
   generate release notes.
3. Open a pull request against `main` and fill out the [pull request template](.github/pull_request_template.md).
   Include the reason for the change and how you verified it.

Maintainers can find release and registry steps in the [release guide](docs/releasing.md).

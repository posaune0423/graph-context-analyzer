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
tests. The pre-commit hook and CI both use the formatter and lint scopes in `deno.json`. The formatter skips generated
npm and coverage output in `dist/` and `coverage/`. Run `deno task test` to run the tests on their own. TypeScript tests
in `tests/` cover the collectors, account handling, and the board. Use only synthetic data in `tests/fixtures/`.

Never attach real transcripts, board exports, or screenshots of real data to an issue or pull request. Use the synthetic
fixtures to reproduce bugs and capture screenshots.

## Measure test coverage

Run `deno task test:coverage` to collect fresh coverage for the source modules loaded by the test suite. The task
prints a summary and writes `coverage/lcov.info` and `coverage/html/index.html`. The `coverage/` directory is ignored
by Git.

CI enforces an 86% line coverage floor, includes the table in the job summary, and uploads the LCOV report as the
`lcov` artifact.

## Benchmark the board

Install the matching Chromium Headless Shell once, then run the optional benchmark.

```sh
deno run -A npm:playwright-core@1.65.2 install --only-shell chromium
deno task bench:board
deno task bench:board --repeat=5 100 1000 5000 20000
```

The default runs 100 sessions once. Each synthetic session has ten turns. Eight accounts share the sessions, with three
children per parent. Each run opens a fresh 1440 × 900 browser context at device pixel ratio 1 and loads the generated
board over localhost. Each JSON line reports milliseconds from navigation to the first completed Canvas draw, the p95
draw callback duration and frame interval across 32 pans at Fit and 100% zoom, and the time to restore all accounts.
Startup excludes collection and HTML generation. Timings depend on machine load, browser and graphics hardware.
The benchmark writes results to stdout and has no CI timing threshold.

## Open a pull request

1. Create a branch from `main` and run `deno task check` before you push.
2. Use Conventional Commits, for example `fix(serve): handle an invalid port`. `git-cliff` uses the commit messages to
   generate release notes.
3. Open a pull request against `main` and fill out the [pull request template](.github/pull_request_template.md).
   Include the reason for the change and how you verified it.

Maintainers can find release and registry steps in the [release guide](docs/releasing.md).

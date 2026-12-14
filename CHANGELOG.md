# Changelog

## v0.3.2

### Features

- Open the board in the browser by default

### Other changes

- Verify opt-out and surface server errors

## v0.3.1

### Fixes

- Separate generated changelog sections
- Keep memory-limited reads on a worker

### Other changes

- Prepare v0.3.1

### Performance

- Reduce full-history analysis time

## v0.3.0

### Documentation

- Separate release sections for v0.2.0

### Features

- Show the last seven days by default

### Fixes

- Preserve preview identity and detail reads during refresh
- Keep child details selectable and exercise packaged workers

### Other changes

- Prepare v0.3.0

### Performance

- Parse transcripts in parallel and show recent sessions first
- Open an interactive history graph before parsing transcripts

## v0.2.0

### Build

- Enforce strict repository checks

### Documentation

- Organize gta docs for the first release
- Add a guide for coding agents
- Use the pstack-orca pull request template
- Lead with a runnable npx quick start

### Features

- スマホのピンチズームと2本指移動に対応
- スマホでカードを折りたたみ詳細を下部に表示
- フィルターと凡例を開閉可能にする

### Fixes

- Report required checks for changelog pull requests
- 全体表示とフォーカスにヘッダーの実寸を反映
- 全体表示の更新後もピンチ倍率を維持
- スマホでカードを画面幅に収めてもターン本文を表示
- Preserve unknown Orca provider names
- Distinguish release coverage artifacts
- Write the coverage summary without ANSI escapes

### Other changes

- Verify benchmark counts against the selected fixture
- Report and enforce line coverage
- Prepare v0.2.0 with searchable package metadata

### Performance

- Index parent edges and benchmark large graphs
- Reuse the overview raster while panning

### Refactoring

- Separate history adapters, graph assembly and board data

## v0.1.0

### Build

- Prepare gta for JSR and npm
- Check commits and pushes with Lefthook

### Documentation

- Write the pull request template in English
- Keep the checklist independent of the runtime
- Add the MIT license
- Add original artwork for gta
- Add repository guidance for gta
- Introduce gta with a synthetic board demo
- Add contributor and reporting guides
- Complete CLI entry point documentation

### Features

- Turn graph-context into the gta CLI
- Filter sessions by account

### Fixes

- Package TypeScript libraries for the board
- Publish npm as @posaune0423/gta

### Other changes

- Allow Deno cold cache output
- Name the CI workflow for its badge
- Automate releases from version tags
- Migrate tests and fixtures to TypeScript
- Add the official review workflow

### Refactoring

- Port gta to Deno

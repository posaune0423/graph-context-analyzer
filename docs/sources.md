# Where the board's data comes from

`gta` reads these local stores without modifying them. Transcript data stays on your machine. The graph shape is `src/lib/contract.ts`.

## Sessions

| Source                                                               | Read by              | Gives                                                                                                |
| -------------------------------------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------- |
| `~/Library/Application Support/orca/agent-session-domain.db`         | `adapters/orca.ts`   | Orca sessions (`agent_session_records`): provider, native id, title, launch folder, model            |
| same DB, `journal_items`                                             | `adapters/orca.ts`   | Turns for providers without a readable transcript (Antigravity, OpenCode, Cursor, Copilot)           |
| `~/.claude/projects/<cwd-slug>/<session>.jsonl`                      | `adapters/claude.ts` | Claude Code turns, usage per API call, and the context attachments                                   |
| `~/.claude/projects/<cwd-slug>/<session>/subagents/agent-<id>.jsonl` | `adapters/claude.ts` | Claude subagents; `agent-<id>.meta.json` names the parent's `toolUseId` and the agent type           |
| `~/.codex/sessions/YYYY/MM/DD/rollout-<local time>-<thread>.jsonl`   | `adapters/codex.ts`  | Codex turns, `token_usage_record` per response, developer and context messages                       |
| `~/.orca/bots/<slug>/bot.json`                                       | `adapters/bots.ts`   | Bot names; a session launched in a bot folder is a bot chat                                          |
| `/Applications/Orca.app/…/renderer/assets/<mascot>-<hash>.svg`       | `adapters/bots.ts`   | The bot picture: `bot.json` `avatar: "mascot:D1"` → `D1-<hash>.svg`, embedded once in `Graph.images` |

Default transcript roots: `$CLAUDE_CONFIG_DIR/projects` (when set), `~/.claude/projects` and each Orca `claude-profiles/*/home/projects` for Claude; `$CODEX_HOME/sessions` (when set), `~/.codex/sessions`, `~/.codex/archived_sessions` and each Orca `codex-accounts/*/home/sessions` for Codex. Most profile homes link back to `~/.claude` and `~/.codex`; the collector dedupes by real path. `--claude-dir` or `--codex-dir` replaces that provider's whole default list. Transcripts written in the range that Orca does not track show as `external`.

## From history to the board

The CLI wires local sources in `src/adapters/local-history.ts`. Claude Code and Codex implement `NativeHistory` for transcript discovery and lazy reads. The Orca adapter reads SQLite session records, journal turns and orchestration mail. Together they supply the `SessionHistory` interface in `src/application/history.ts`. Another history source can supply the same interface to `assembleGraph` without opening a local store.

`assembleGraph` clips sessions to the requested period, carries earlier context into the first visible turn, resolves resumed session IDs and connects turn endpoints. Graph version 1 stores the agent's provider, account, role and model directly on the session node.

On first launch the local server reads session metadata, available title indexes, and known relationship headers. Opening a candidate session reads its transcript while the full period loads. Candidates whose turns fall outside the selected period disappear when the full graph arrives.

On POSIX systems, `gta serve` stores parsed transcripts and the latest board under `$XDG_CACHE_HOME/graph-context-analyzer` (default `~/.cache/graph-context-analyzer`). These owner-only files can contain conversation text. Changed source files are parsed again. Remove the `transcripts-v1` and `board-v1` subdirectories to clear the history caches. If a cache is unavailable, the server reads the original sources.

The static export embeds all referenced text. In live mode, `src/board/data.ts` fetches a fresh graph for each period and requests text by content hash. Its `maxBlobs` option bounds the browser's retained bodies (default 128). Its `prefetchConcurrency` option controls how many requests can be active before speculative reads wait (default 4). The HTTP handler in `src/server/handler.ts` accepts a graph loader and its own `blobCapacity` in characters (default 400 million). The server retains the latest graph's bodies even when they exceed that budget. Concurrent misses for one period share a refill.

## Context decomposition

Claude Code (2.1.3xx) records the request context as `attachment` entries:

- `prompt_snapshot.systemPrompt` → `system`, split into items at markdown headings; `prompt_snapshot.tools` → `tools`, one item per tool.
- `instructions.files` → `instructions` (CLAUDE.md, rules) and `memory` (`AutoMem`).
- `skill_listing` → `skills`, one item per `- name: description` line. `mcp_instructions_delta` → `mcp`, one item per server.
- `deferred_tools_delta`, `environment`, `session_context`, `date`, `model` → `tools` / `environment`. `hook_success` with content → `hook`.
- A meta user message starting `Base directory for this skill:`, or a `Read` of a `SKILL.md`, → `skill`.

Older transcripts without these attachments fall back to `<system-reminder>` blocks in user messages.

Codex rollouts carry the same pieces as messages:

- `session_meta.base_instructions` → `system`. `additional_tools` → `tools`.
- Developer messages by opening tag: `<skills_instructions>` → `skills`, `<tools>` → `mcp` (deferred namespaces), `<permissions instructions>` → `environment`, `## Memory` → `memory`, "You are … a bot that runs in Orca" → `persona`, anything else → `harness`.
- User messages: `# AGENTS.md instructions for …` → `instructions`, `<environment_context>` → `environment`; the rest is the prompt.
- A tool call whose input mentions `…/SKILL.md` → `skill`. Code-mode `exec` calls count the nested `tools.<name>(…)` calls.

Context seen before the first model call is the session's `base`; later injections are that turn's `added`. Part tokens are estimates (`estimateTokens`); `usage` is what the provider measured. The board shows the gap as unattributed.

## Edges

From `~/Library/Application Support/orca/orchestration.db`:

- `dispatch_contexts` (+ `tasks`, `runs`) → `dispatch`, creator → assignee, body = task spec.
- `messages` (except `heartbeat`) → `worker_done`, `status`, `question`, `handoff`, `escalation`, `merge_ready`, `decision_gate`.

Mail addresses resolve to sessions as follows: `orca_session_id:<id>` directly (older `orca_session_id:claude_<uuid>` through the Claude native id), `dispatch:<ctx>` and `structworker_…` through `dispatch_contexts`, `run:<id>` through `runs.coordinator_orca_session_id` (mail to a bot goes to its run). `orca:items` is the item tracker and shows as a system card.

An edge's `fromTurn` is the sender's turn running at send time; `toTurn` is the first receiver turn that starts no earlier than 5 s before the send, preferring a turn whose prompt header (`──── From: NAME (handle) (type) ────`) names the sender. Claude subagents link through the parent's Agent `tool_use` id; Codex child threads through `session_meta.source.subagent.thread_spawn.parent_thread_id`, anchored by time.

## Provider marks

`src/board/logos/` holds the marks the board shows instead of provider names. Claude, Codex (OpenAI), OpenCode and Copilot are the SVGs Orca draws in its agent picker; Orca loads Antigravity, Cursor and its own mark as favicons at runtime, so those three are 64px PNGs of the macOS app icons. `lib/render.ts` inlines them as data URLs.

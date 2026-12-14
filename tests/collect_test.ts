import { DatabaseSync } from "node:sqlite"
import { Buffer } from "node:buffer"
import { assert } from "@std/assert"
import { afterAll, beforeAll, describe, test } from "@std/testing/bdd"
import { expect } from "@std/expect"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { get } from "node:http"
import os from "node:os"
import path from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"
import type { ContextPart, Graph, Provider } from "../src/lib/contract.ts"
import { collect } from "../src/adapters/local-history.ts"
import { parseClaude } from "../src/adapters/claude.ts"
import { parseTime, range } from "../src/application/query.ts"
import { TurnBuilder } from "../src/adapters/transcript.ts"
import { parseCodex } from "../src/adapters/codex.ts"
import { BlobStore } from "../src/lib/parts.ts"
import { Orca, type OrcaSession } from "../src/adapters/orca.ts"
import { renderBoard } from "../src/lib/render.ts"
import { byPeriod, byProvider } from "../src/board/filter.ts"
import { makeGraph } from "./fixtures/synthetic-graph.ts"
// One coordinator bot (Claude) dispatches a Codex worker, runs a Claude subagent and gets the worker's report;
// an Antigravity chat lives only in Orca's journal; an older chat falls outside the range.
const ID = {
  coord: "c0000000-0000-4000-8000-000000000001",
  coordNative: "aaaaaaaa-0000-4000-8000-000000000001",
  worker: "c0000000-0000-4000-8000-000000000002",
  workerThread: "01a00000-0000-7000-8000-000000000002",
  agy: "c0000000-0000-4000-8000-000000000003",
  old: "c0000000-0000-4000-8000-000000000004",
  codexChild: "01a00000-0000-7000-8000-00000000000b",
}
const MASCOT = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="4"/></svg>'
const FROM = new Date("2026-12-11T10:00:00Z")
const TO = new Date("2026-12-11T12:00:00Z")
const ms = (iso: string) => new Date(iso).getTime()
let root: string
let graph: Graph
const byId = (id: string, source = graph) => {
  const session = source.sessions.find((s) => s.id === id)
  assert(session, `Expected session ${id}`)
  return session
}
const lines = (entries: readonly unknown[]) => entries.map((e) => JSON.stringify(e)).join("\n")
const jsonl = (file: string, entries: readonly unknown[]) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `${lines(entries)}\n`)
}
const claudeUser = (at: string, content: string | Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({
  type: "user",
  timestamp: at,
  sessionId: ID.coordNative,
  message: { role: "user", content },
  ...extra,
})
const claudeAssistant = (
  at: string,
  id: string,
  content: Record<string, unknown>[],
  usage = { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200, output_tokens: 50 },
) => ({
  type: "assistant",
  timestamp: at,
  sessionId: ID.coordNative,
  message: { id, model: "claude-opus-5-5", content, usage },
})
function writeClaude(projects: string, botDir: string): void {
  const dir = path.join(projects, "-tmp-bot")
  jsonl(path.join(dir, `${ID.coordNative}.jsonl`), [
    {
      type: "attachment",
      timestamp: "2026-12-11T09:29:00Z",
      attachment: {
        type: "prompt_snapshot",
        systemPrompt: ["You are an agent.\n\n# Harness\nRules.\n\n# Memory\nRemember things."],
        tools: [
          { name: "Bash", description: "Run a shell command", input_schema: { type: "object" } },
          { name: "Read", description: "Read a file", input_schema: { type: "object" } },
        ],
      },
    },
    {
      type: "attachment",
      timestamp: "2026-12-11T09:29:00Z",
      attachment: {
        type: "instructions",
        files: [
          { path: `${botDir}/CLAUDE.md`, type: "Project", content: "# Project rules\nUse bun." },
          { path: `${botDir}/memory/MEMORY.md`, type: "AutoMem", content: "- a memory" },
        ],
      },
    },
    {
      type: "attachment",
      timestamp: "2026-12-11T09:29:00Z",
      attachment: {
        type: "skill_listing",
        isInitial: true,
        content: "- alpha: does alpha things\n- beta: does beta things",
      },
    },
    claudeUser("2026-12-11T09:30:00Z", "old work"),
    claudeAssistant("2026-12-11T09:31:00Z", "msg_0", [{ type: "text", text: "done with old work" }]),
    claudeUser("2026-12-11T10:05:00Z", "ship feature X"),
    {
      type: "attachment",
      timestamp: "2026-12-11T10:05:01Z",
      attachment: { type: "hook_success", hookName: "UserPromptSubmit", content: "hook says hi" },
    },
    claudeAssistant("2026-12-11T10:05:30Z", "msg_1", [
      { type: "tool_use", id: "toolu_read", name: "Read", input: { file_path: "/skills/alpha/SKILL.md" } },
      {
        type: "tool_use",
        id: "toolu_sub1",
        name: "Agent",
        input: { description: "look around", subagent_type: "explorer" },
      },
    ]),
    // The same response repeated per content block must count as one call.
    claudeAssistant("2026-12-11T10:05:31Z", "msg_1", [{ type: "text", text: "thinking out loud" }]),
    claudeUser("2026-12-11T10:05:40Z", [
      { type: "tool_result", tool_use_id: "toolu_read", content: "# Alpha skill body" },
    ]),
    claudeUser(
      "2026-12-11T10:07:00Z",
      [{ type: "tool_result", tool_use_id: "toolu_sub1", content: "explorer report" }],
      { toolUseResult: { status: "completed", agentId: "sub1" } },
    ),
    claudeAssistant("2026-12-11T10:08:00Z", "msg_2", [{ type: "text", text: "dispatching the worker" }], {
      input_tokens: 20,
      cache_read_input_tokens: 5000,
      cache_creation_input_tokens: 0,
      output_tokens: 80,
    }),
    claudeUser(
      "2026-12-11T10:40:00Z",
      "\u2500\u2500\u2500\u2500 From: Worker (structworker_w1) (worker_done) \u2500\u2500\u2500\u2500\nSubject: done\nFeature X shipped </script><img src=x>",
    ),
    claudeAssistant("2026-12-11T10:41:00Z", "msg_3", [{ type: "text", text: "thanks" }]),
    { type: "ai-title", aiTitle: "Coordinator" },
  ])
  const sub = path.join(dir, ID.coordNative, "subagents")
  jsonl(path.join(sub, "agent-sub1.jsonl"), [
    {
      type: "user",
      agentId: "sub1",
      isSidechain: true,
      timestamp: "2026-12-11T10:06:00Z",
      message: { role: "user", content: "look around" },
    },
    {
      type: "assistant",
      agentId: "sub1",
      isSidechain: true,
      timestamp: "2026-12-11T10:06:30Z",
      message: {
        id: "msg_s1",
        model: "claude-opus-5-5",
        content: [{ type: "text", text: "explorer report" }],
        usage: { input_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 300, output_tokens: 20 },
      },
    },
  ])
  writeFileSync(
    path.join(sub, "agent-sub1.meta.json"),
    JSON.stringify({ agentType: "explorer", description: "look around", toolUseId: "toolu_sub1" }),
  )
}
// A parent whose only turn is before the range, with a child that runs inside it.
function writeOrphanChild(projects: string): void {
  const parent = "cccccccc-0000-4000-8000-000000000007"
  const dir = path.join(projects, "-tmp-other")
  jsonl(path.join(dir, `${parent}.jsonl`), [
    {
      type: "user",
      timestamp: "2026-12-11T08:00:00Z",
      sessionId: parent,
      message: { role: "user", content: "start a long job" },
    },
  ])
  const sub = path.join(dir, parent, "subagents")
  jsonl(path.join(sub, "agent-orphan1.jsonl"), [
    {
      type: "user",
      agentId: "orphan1",
      isSidechain: true,
      timestamp: "2026-12-11T10:50:00Z",
      message: { role: "user", content: "keep going" },
    },
  ])
  writeFileSync(
    path.join(sub, "agent-orphan1.meta.json"),
    JSON.stringify({ description: "late child", toolUseId: "toolu_late" }),
  )
}

// A Codex child of the worker that is still running: it never recorded task_complete.
function writeCodexChild(sessions: string): void {
  jsonl(path.join(sessions, "2026", "12", "11", `rollout-2026-12-11T19-20-00-${ID.codexChild}.jsonl`), [
    {
      timestamp: "2026-12-11T10:20:00Z",
      type: "session_meta",
      payload: {
        id: ID.codexChild,
        source: {
          subagent: {
            thread_spawn: { parent_thread_id: ID.workerThread, agent_nickname: "Galileo", agent_role: "explorer" },
          },
        },
      },
    },
    { timestamp: "2026-12-11T10:20:01Z", type: "event_msg", payload: { type: "task_started", turn_id: "c1" } },
    {
      timestamp: "2026-12-11T10:20:02Z",
      type: "response_item",
      payload: {
        type: "agent_message",
        author: "/root",
        content: [{ type: "input_text", text: "Message Type: NEW_TASK\n" }],
      },
    },
    {
      timestamp: "2026-12-11T10:22:00Z",
      type: "response_item",
      payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "still looking" }] },
    },
  ])
}

function writeCodex(sessions: string): void {
  const at = (s: string) => `2026-12-11T10:${s}Z`
  jsonl(path.join(sessions, "2026", "12", "11", `rollout-2026-12-11T19-10-00-${ID.workerThread}.jsonl`), [
    {
      timestamp: at("10:00"),
      type: "session_meta",
      payload: {
        id: ID.workerThread,
        cwd: "/tmp/wt",
        context_window: 400000,
        base_instructions: { text: "You are Codex.\n\n# Personality\nBe brief.\n\n# Tools\nUse them." },
      },
    },
    { timestamp: at("10:00"), type: "event_msg", payload: { type: "task_started", turn_id: "t1" } },
    {
      timestamp: at("10:00"),
      type: "response_item",
      payload: {
        type: "additional_tools",
        tools: [
          {
            type: "namespace",
            name: "functions",
            tools: [{ name: "exec_command", description: "Run a command", parameters: {} }],
          },
        ],
      },
    },
    {
      timestamp: at("10:00"),
      type: "response_item",
      payload: {
        type: "message",
        role: "developer",
        content: [
          { type: "input_text", text: "You are Codex.\n\n# Personality\nBe brief." },
          {
            type: "input_text",
            text: "<skills_instructions>\n- gamma: gamma skill\n- delta: delta skill\n</skills_instructions>",
          },
        ],
      },
    },
    {
      timestamp: at("10:00"),
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "# AGENTS.md instructions for /tmp/wt\n\n<INSTRUCTIONS>Be good.</INSTRUCTIONS>" },
          { type: "input_text", text: "<environment_context>\n  <cwd>/tmp/wt</cwd>\n</environment_context>" },
        ],
      },
    },
    { timestamp: at("10:01"), type: "turn_context", payload: { turn_id: "t1", model: "gpt-6.2-sol" } },
    {
      timestamp: at("10:01"),
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [
          {
            type: "input_text",
            text:
              "You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\n\n=== TASK ===\nBuild feature X",
          },
        ],
      },
    },
    {
      timestamp: at("10:02"),
      type: "response_item",
      payload: {
        type: "custom_tool_call",
        name: "exec",
        call_id: "c1",
        input: "await tools.exec_command({cmd: 'cat skills/gamma/SKILL.md'})",
      },
    },
    {
      timestamp: at("10:03"),
      type: "response_item",
      payload: {
        type: "custom_tool_call_output",
        call_id: "c1",
        output: [{ type: "input_text", text: "# Gamma skill body" }],
      },
    },
    {
      timestamp: at("10:03"),
      type: "token_usage_record",
      payload: {
        response_id: "r1",
        model: "gpt-6.2-sol",
        usage: { input_tokens: 9000, cached_input_tokens: 8000, cache_write_input_tokens: 0, output_tokens: 100 },
      },
    },
    {
      timestamp: at("10:04"),
      type: "response_item",
      payload: {
        type: "function_call",
        name: "exec_command",
        call_id: "c2",
        arguments: JSON.stringify({ cmd: "bun test" }),
      },
    },
    {
      timestamp: at("10:05"),
      type: "response_item",
      payload: { type: "function_call_output", call_id: "c2", output: "12 pass" },
    },
    {
      timestamp: at("38:00"),
      type: "token_usage_record",
      payload: {
        response_id: "r2",
        model: "gpt-6.2-sol",
        usage: { input_tokens: 12000, cached_input_tokens: 9000, cache_write_input_tokens: 0, output_tokens: 200 },
      },
    },
    {
      timestamp: at("39:00"),
      type: "response_item",
      payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Feature X shipped" }] },
    },
  ])
}
function record(
  id: string,
  provider: Provider,
  handle: Record<string, string>,
  extra: Pick<OrcaSession, "createdAt" | "updatedAt"> & {
    launchDirectory?: string
    conversationName?: string
    accountHome?: { path: string }
  },
): string {
  return JSON.stringify({
    sessionId: id,
    provider,
    providerHandleChain: [{ handle }],
    location: { workspaceId: `folder:${id}` },
    ...extra,
  })
}
function writeOrca(dir: string, botDir: string): void {
  mkdirSync(dir, { recursive: true })
  const s = new DatabaseSync(path.join(dir, "agent-session-domain.db"))
  s.exec("create table agent_session_records (session_id text primary key, record_json text not null)")
  s.exec("create table journal_chat_state (session_id text primary key, epoch text)")
  s.exec(
    "create table journal_items (session_id text, epoch text, item_id text, kind text, message_role text, hidden integer default 0, root integer default 1, sequence integer, sequence_index integer default 0, ordinal integer default 0, payload_json text)",
  )
  const rec = s.prepare("insert into agent_session_records values (?, ?)")
  rec.run(
    ID.coord,
    record(
      ID.coord,
      "claude",
      { provider: "claude", sessionId: ID.coordNative },
      {
        launchDirectory: botDir,
        conversationName: "Tech lead chat",
        createdAt: ms("2026-12-11T09:00:00Z"),
        updatedAt: ms("2026-12-11T11:30:00Z"),
      },
    ),
  )
  rec.run(
    ID.worker,
    record(
      ID.worker,
      "codex",
      { provider: "codex", threadId: ID.workerThread },
      {
        launchDirectory: "/tmp/wt",
        conversationName: "Feature X worker",
        createdAt: ms("2026-12-11T10:09:00Z"),
        updatedAt: ms("2026-12-11T10:40:00Z"),
      },
    ),
  )
  rec.run(
    ID.agy,
    record(
      ID.agy,
      "antigravity",
      { transport: "acp", agent: "antigravity", nativeId: "agy-native" },
      {
        accountHome: { path: path.join(dir, "demo-account") },
        conversationName: "Antigravity chat",
        createdAt: ms("2026-12-11T10:19:00Z"),
        updatedAt: ms("2026-12-11T10:30:00Z"),
      },
    ),
  )
  rec.run(
    ID.old,
    record(
      ID.old,
      "claude",
      { provider: "claude", sessionId: "bbbbbbbb-0000-4000-8000-000000000009" },
      { conversationName: "Yesterday", createdAt: ms("2026-12-11T01:00:00Z"), updatedAt: ms("2026-12-11T02:00:00Z") },
    ),
  )
  s.prepare("insert into journal_chat_state values (?, 'e1')").run(ID.agy)
  const item = s.prepare(
    "insert into journal_items (session_id, epoch, item_id, kind, message_role, sequence, payload_json) values (?, 'e1', ?, ?, ?, ?, ?)",
  )
  const blocks = (text: string) => [{ type: "text", text }]
  item.run(
    ID.agy,
    "i1",
    "message",
    "user",
    1,
    JSON.stringify({
      observedAt: ms("2026-12-11T10:20:00Z"),
      body: { kind: "message", role: "user", blocks: blocks("translate the docs") },
    }),
  )
  item.run(
    ID.agy,
    "i2",
    "turn",
    null,
    2,
    JSON.stringify({
      itemId: "turn1",
      body: {
        kind: "turn",
        startedAt: ms("2026-12-11T10:20:00Z"),
        completedAt: ms("2026-12-11T10:25:00Z"),
        contextUsage: {
          used: {
            usage: { inputTokens: 25000, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, outputTokens: 0 },
          },
          window: { tokens: 1048576 },
        },
      },
    }),
  )
  item.run(
    ID.agy,
    "i3",
    "tool-call",
    null,
    3,
    JSON.stringify({
      observedAt: ms("2026-12-11T10:21:00Z"),
      body: {
        kind: "tool-call",
        name: "execute",
        input: { command: "git status" },
        output: { head: "On branch main", byteLength: 4000 },
      },
    }),
  )
  item.run(
    ID.agy,
    "i4",
    "message",
    "assistant",
    4,
    JSON.stringify({
      observedAt: ms("2026-12-11T10:24:00Z"),
      body: { kind: "message", role: "assistant", blocks: blocks("translated") },
    }),
  )
  // The next prompt arrives later; it must not stretch the first turn past its recorded completion.
  item.run(
    ID.agy,
    "i5",
    "message",
    "user",
    5,
    JSON.stringify({
      observedAt: ms("2026-12-11T11:30:00Z"),
      body: { kind: "message", role: "user", blocks: blocks("and the README") },
    }),
  )
  s.close()
  const o = new DatabaseSync(path.join(dir, "orchestration.db"))
  o.exec("create table runs (id text primary key, coordinator_orca_session_id text)")
  o.exec("create table tasks (id text primary key, task_title text, display_name text, spec text)")
  o.exec(
    "create table dispatch_contexts (id text primary key, run_id text, task_id text, assignee_handle text, assignee_orca_session_id text, creator_orca_session_id text, creator_dispatch_id text, created_at text)",
  )
  o.exec(
    "create table messages (id text, from_handle text, to_handle text, subject text, body text, type text, created_at text)",
  )
  // run_1's coordinator was cleared when its chat closed; its dispatches still name the coordinator.
  o.exec("insert into runs values ('run_1', null)")
  o.exec("insert into tasks values ('task_1', 'Feature X', null, 'Build feature X')")
  o.prepare(
    "insert into dispatch_contexts values ('ctx_1', 'run_1', 'task_1', 'structworker_w1', ?, ?, null, '2026-12-11 10:09:00')",
  ).run(ID.worker, ID.coord)
  const msg = o.prepare("insert into messages values (?, ?, ?, ?, ?, ?, ?)")
  msg.run("m1", "structworker_w1", "run:run_1", "done", "Feature X shipped", "worker_done", "2026-12-11 10:39:58")
  msg.run("m2", "structworker_w1", "run:run_1", "", "", "heartbeat", "2026-12-11 10:30:00")
  msg.run(
    "m3",
    "orca:items",
    `orca_session_id:${ID.coord.toUpperCase()}`,
    "item moved",
    "",
    "status",
    "2026-12-11 10:41:00",
  )
  msg.run("m4", "structworker_w1", "run:run_1", "too early", "", "status", "2026-12-11 08:00:00")
  o.close()
}
beforeAll(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), "gta-"))
  const botDir = path.join(root, "bots", "tech-lead")
  mkdirSync(botDir, { recursive: true })
  writeFileSync(path.join(botDir, "bot.json"), JSON.stringify({ id: "bot-1", name: "Tech Lead", avatar: "mascot:D1" }))
  // Orca bundles each mascot as <id>-<hash>.svg next to rim and cut-out variants.
  const assets = path.join(root, "orca-assets")
  mkdirSync(assets)
  writeFileSync(path.join(assets, "D1-AbCd_12-.svg"), MASCOT)
  writeFileSync(path.join(assets, "D1-rim-XyZ12345.webp"), "not this one")
  // A sibling whose folder name is a prefix of tech-lead must not claim its sessions.
  mkdirSync(path.join(root, "bots", "tech"))
  writeFileSync(path.join(root, "bots", "tech", "bot.json"), JSON.stringify({ id: "bot-0", name: "Tech" }))
  writeClaude(path.join(root, "claude"), botDir)
  writeOrphanChild(path.join(root, "claude"))
  writeCodex(path.join(root, "codex"))
  writeCodexChild(path.join(root, "codex"))
  writeOrca(path.join(root, "orca"), botDir)
  graph = await collect({
    from: FROM,
    to: TO,
    orcaDir: path.join(root, "orca"),
    claudeRoots: [path.join(root, "claude")],
    codexRoots: [path.join(root, "codex")],
    botsDir: path.join(root, "bots"),
    orcaAssets: path.join(root, "orca-assets"),
  })
})
afterAll(() => rmSync(root, { recursive: true, force: true }))
describe("collect", () => {
  test("includes sessions active in the range, with roles from Orca", () => {
    const roles = Object.fromEntries(graph.sessions.map((s) => [s.id, s.role]))
    expect(roles).toEqual({
      [ID.coord]: "bot",
      [ID.worker]: "worker",
      [ID.agy]: "chat",
      "claude-sub:sub1": "subagent",
      "claude-sub:orphan1": "subagent",
      [`codex:${ID.codexChild}`]: "subagent",
      "orca:items": "system",
    })
    expect(byId(ID.coord).subtitle).toBe("Tech Lead")
    expect(byId(ID.coord).avatar).toBe("mascot:D1")
    expect(graph.images["mascot:D1"]).toBe(`data:image/svg+xml;base64,${Buffer.from(MASCOT).toString("base64")}`)
    expect(byId(ID.worker).avatar).toBeNull()
    expect(byId(ID.worker).parentId).toBe(ID.coord)
    expect(byId("claude-sub:sub1").parentId).toBe(ID.coord)
  })
  test("keeps whole-session turn indexes and counts the turns before the range", () => {
    const coord = byId(ID.coord)
    expect(coord.turnsBefore).toBe(1)
    expect(coord.turns.map((t) => t.index)).toEqual([1, 2])
    expect(coord.turns[0]?.prompt).toBe("ship feature X")
    expect(Object.values(graph.blobs).some((b) => b.includes("old work"))).toBe(false)
  })
  test("decomposes the Claude base context into system sections, tools, instructions, memory and skills", () => {
    const base = Object.fromEntries(byId(ID.coord).base.map((p) => [p.kind, p]))
    expect(base["system"]?.items?.map((i) => i.label).sort()).toEqual(["(preamble)", "Harness", "Memory"])
    expect(base["tools"]?.items?.map((i) => i.label).sort()).toEqual(["Bash", "Read"])
    expect(base["instructions"]?.items?.[0]?.label).toContain("CLAUDE.md")
    expect(base["memory"]?.items?.[0]?.label).toContain("MEMORY.md")
    expect(base["skills"]?.items?.map((i) => i.label).sort()).toEqual(["alpha", "beta"])
  })
  test("records what each Claude turn added and its measured usage", () => {
    const turn = byId(ID.coord).turns[0]
    assert(turn, "The fixture must have a turn")
    const kinds = turn.added.map((p) => p.kind)
    expect(kinds).toEqual(expect.arrayContaining(["prompt", "hook", "skill", "tool-result", "output"]))
    expect(turn.added.find((p) => p.kind === "skill")?.label).toBe("skill \u00b7 alpha")
    expect(turn.usage).toMatchObject({
      requests: 2,
      peak: 5020,
      input: 20,
      cacheRead: 5000,
      cacheWrite: 0,
      output: 130,
    })
    expect(turn.tools.map((t) => t.name).sort()).toEqual(["Agent", "Read"])
  })
  test("decomposes the Codex worker: base instructions, tools, skills, AGENTS.md, and the real prompt", () => {
    const worker = byId(ID.worker)
    const kinds = worker.base.map((p) => p.kind).sort()
    expect(kinds).toEqual(["environment", "instructions", "skills", "system", "tools"])
    expect(
      worker.base
        .find((p) => p.kind === "skills")
        ?.items?.map((i) => i.label)
        .sort(),
    ).toEqual(["(preamble)", "delta", "gamma"])
    const [turn] = worker.turns
    assert(turn, "The fixture must have a turn")
    expect(turn.prompt).toBe("Build feature X")
    const dispatch = turn.added.find((p) => p.kind === "message")
    expect(dispatch?.items?.map((i) => i.label).sort()).toEqual(["Orca worker preamble", "task"])
    expect(turn.tools).toEqual(
      expect.arrayContaining([
        { name: "exec:exec_command", count: 1 },
        { name: "exec_command", count: 1 },
      ]),
    )
    expect(turn.added.find((p) => p.kind === "skill")?.label).toBe("skill \u00b7 gamma")
    expect(turn.usage).toMatchObject({
      requests: 2,
      peak: 12000,
      cacheRead: 9000,
      input: 3000,
      output: 300,
      window: 400000,
    })
  })
  test("reads Antigravity turns from Orca's journal", () => {
    const [turn] = byId(ID.agy).turns
    assert(turn, "The fixture must have a turn")
    expect(byId(ID.agy).source).toBe("orca-journal")
    expect(byId(ID.agy).account?.label).toMatch(/^antigravity:profile-[a-f0-9]{12}$/)
    expect(turn.prompt).toBe("translate the docs")
    expect(turn.tools).toEqual([{ name: "execute", count: 1 }])
    expect(turn.usage).toMatchObject({ peak: 25000, window: 1048576 })
    expect(turn.added.find((p) => p.kind === "tool-result")?.tokens).toBe(1000)
  })
  test("anchors dispatch and report edges to the turns that sent and received them", () => {
    const dispatch = graph.edges.find((e) => e.kind === "dispatch")
    expect(dispatch).toMatchObject({
      from: ID.coord,
      to: ID.worker,
      fromTurn: 1,
      toTurn: 0,
      subject: "Feature X",
    })
    assert(dispatch?.blob !== null && dispatch?.blob !== undefined, "The dispatch must point to its body")
    expect(graph.blobs[dispatch.blob]).toBe("Build feature X")
    expect(graph.edges.find((e) => e.kind === "worker_done")).toMatchObject({
      from: ID.worker,
      to: ID.coord,
      fromTurn: 0,
      toTurn: 2,
      subject: "done",
    })
    expect(byId(ID.coord).turns[1]?.from).toBe(ID.worker)
    expect(byId(ID.coord).turns[1]?.prompt.startsWith("Subject: done")).toBe(true)
    expect(graph.edges.filter((e) => e.kind === "status").map((e) => e.from)).toEqual(["orca:items"])
  })
  test("links a Claude subagent both ways", () => {
    expect(graph.edges.find((e) => e.kind === "subagent")).toMatchObject({
      from: ID.coord,
      to: "claude-sub:sub1",
      fromTurn: 1,
      toTurn: 0,
    })
    expect(graph.edges.find((e) => e.kind === "subagent_done")).toMatchObject({
      from: "claude-sub:sub1",
      to: ID.coord,
      toTurn: 1,
    })
    expect(byId("claude-sub:sub1")).toMatchObject({ title: "look around", subtitle: "explorer" })
  })
  test("every blob a part or edge points at is present", () => {
    const keys = [
      ...graph.sessions
        .flatMap((s) => [...s.base, ...s.turns.flatMap((t) => t.added)])
        .flatMap((p) => [p.blob, ...(p.items ?? []).map((i) => i.blob)]),
      ...graph.edges.map((e) => e.blob),
    ].filter((k) => k !== null)
    for (const k of keys) expect(typeof graph.blobs[k]).toBe("string")
    expect(Object.keys(graph.blobs).length).toBe(new Set(keys).size)
  })
})

describe("renderBoard", () => {
  const dataOf = (html: string): Graph => {
    const m = /<script type="application\/json" id="graph-data">([\s\S]*?)<\/script>/.exec(html)
    const json = m?.[1]
    assert(json !== undefined, "The board must include its graph data")
    return JSON.parse(json)
  }

  test("inlines the graph so it round-trips, and transcript text cannot close the script tag", async () => {
    const html = await renderBoard(graph)
    expect(dataOf(html)).toEqual(graph)
    expect(Object.values(graph.blobs).some((b) => b.includes("</script><img"))).toBe(true)
    expect(html).not.toContain("</script><img")
  })

  test("produces one self-contained file with the bundled board", async () => {
    const html = await renderBoard(makeGraph({ sessions: 12, seed: 3 }))
    expect(html).not.toContain('src="board.js"')
    expect(html).not.toContain('href="board.css"')
    for (const logo of ["claude.svg", "codex.svg", "antigravity.png", "opencode.svg"]) {
      const bytes = readFileSync(new URL(`../src/board/logos/${logo}`, import.meta.url))
      expect(html).toContain(bytes.toString("base64"))
    }
    expect(dataOf(html).sessions).toHaveLength(12)
  })
})

test("UTF-8 transcript records survive malformed neighbors, CRLF, and a final line without a newline", () => {
  const prompt = "synthetic \u65e5\u672c\u8a9e"
  const claude = JSON.stringify({ type: "user", message: { content: prompt } })
  const codex = JSON.stringify({
    type: "response_item",
    payload: { type: "message", role: "user", content: [{ text: prompt }] },
  })
  for (const [parse, row] of [[parseClaude, claude], [parseCodex, codex]] as const) {
    const store = new BlobStore()
    const session = parse(
      "synthetic.jsonl",
      Buffer.from(`{"type":"api-request-mirror","sessionId":"ignored"}\r\n{bad JSON}\r\n\r\n${row}`),
      store,
    )
    expect(session.turns.map((t) => t.prompt)).toEqual([prompt])
    expect(Object.values(store.blobs)).toContain(prompt)
    expect(session.nativeId).not.toBe("ignored")
  }
})

describe("turn previews", () => {
  test("a Codex child thread shows the task mail it was started with", () => {
    const s = parseCodex(
      "rollout-2026-12-11T19-00-00-01a00000-0000-7000-8000-000000000009.jsonl",
      lines([
        {
          timestamp: "2026-12-11T10:00:00Z",
          type: "session_meta",
          payload: {
            id: "child",
            source: {
              subagent: {
                thread_spawn: { parent_thread_id: "parent", agent_nickname: "Galileo", agent_role: "explorer" },
              },
            },
          },
        },
        { timestamp: "2026-12-11T10:00:01Z", type: "event_msg", payload: { type: "task_started", turn_id: "t1" } },
        {
          timestamp: "2026-12-11T10:00:02Z",
          type: "response_item",
          payload: {
            type: "agent_message",
            author: "/root",
            content: [
              { type: "input_text", text: "Message Type: NEW_TASK\nTask name: /root/routes\n" },
              { type: "encrypted_content", encrypted_content: "gAAA" },
            ],
          },
        },
      ]),
      new BlobStore(),
    )
    expect(s).toMatchObject({ parentNativeId: "parent", subtitle: "Galileo \u00b7 explorer" })
    expect(s.turns[0]?.prompt).toBe("Message Type: NEW_TASK Task name: /root/routes (payload encrypted)")
  })

  test("a Claude task notification shows its summary", () => {
    const notice =
      "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command finished</summary>\n</task-notification>"
    const s = parseClaude(
      "s.jsonl",
      lines([{ type: "user", timestamp: "2026-12-11T10:00:00Z", message: { role: "user", content: notice } }]),
      new BlobStore(),
    )
    expect(s.turns[0]?.prompt).toBe("task notification: Background command finished")
  })
})

function gtaCommand(args: string[]): Deno.Command {
  // Isolate GTA's history cache while reusing the test runner's installed dependencies.
  const info = new Deno.Command(Deno.execPath(), { args: ["info", "--json"] }).outputSync()
  const { denoDir } = JSON.parse(new TextDecoder().decode(info.stdout)) as { denoDir: string }
  return new Deno.Command(Deno.execPath(), {
    env: { XDG_CACHE_HOME: path.join(root, "cache"), DENO_DIR: denoDir },
    args: [
      "run",
      "-A",
      fileURLToPath(new URL("../src/cli.ts", import.meta.url)),
      ...args,
      "--orca-dir",
      path.join(root, "orca"),
      "--claude-dir",
      path.join(root, "claude"),
      "--codex-dir",
      path.join(root, "codex"),
      "--bots-dir",
      path.join(root, "bots"),
      "--orca-app",
      path.join(root, "no-orca-app"),
    ],
    stdout: "piped",
    stderr: "inherit",
  })
}

describe("gta serve", () => {
  let proc: Deno.ChildProcess | undefined
  let base: string

  beforeAll(async () => {
    proc = gtaCommand(["serve", "--port", "0"]).spawn()
    const reader = proc.stdout.getReader()
    let out = ""
    while (!/board\s+(\S+)/.test(out)) {
      // deno-lint-ignore no-await-in-loop -- Read stdout in order until the server announces its URL.
      const { value, done } = await reader.read()
      if (done) throw new Error(`gta serve exited: ${out}`)
      out += new TextDecoder().decode(value)
    }
    const url = /board\s+(\S+)/.exec(out)?.[1]
    assert(url, "gta serve must print its board URL")
    base = url
  })

  afterAll(async () => {
    if (proc) {
      proc.kill()
      await proc.status
    }
  })

  test("collects the period the board asks for", async () => {
    const res = await fetch(`${base}graph.json?from=${FROM.toISOString()}&to=${TO.toISOString()}`)
    const g: Graph = await res.json()
    expect(g.range).toEqual({ from: FROM.toISOString(), to: TO.toISOString() })
    expect(g.sessions.map((s) => s.id)).toContain(ID.coord)
    const early: Graph = await (await fetch(`${base}graph.json?from=2026-12-11T09:00:00Z&to=2026-12-11T09:45:00Z`))
      .json()
    expect(early.sessions.map((s) => s.id)).toEqual([ID.coord])
  })

  test("the live page starts with session metadata across the requested period", async () => {
    const query = `from=${FROM.toISOString()}&to=${TO.toISOString()}`
    const html = await (await fetch(`${base}?${query}`)).text()
    const json = /<script[^>]+id="graph-data"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1]
    assert(json)
    const preview: Graph = JSON.parse(json)
    expect(preview.sessions.length).toBeGreaterThan(3)
    expect(preview.sessions.map((s) => s.id)).toContain(ID.coord)
    expect(byId(ID.coord, preview).account).toEqual(byId(ID.coord).account)
    expect(byId(ID.coord, preview)).toMatchObject({ pendingDetails: true, title: "Tech lead chat", turns: [] })
    expect(byId("claude-sub:sub1", preview)).toMatchObject({ title: "look around", parentId: ID.coord })
    const full: Graph = await (await fetch(`${base}graph.json?${query}`)).json()
    expect(byId(ID.coord, full).turns.map((t) => t.index)).toEqual([1, 2])
    expect(byId(ID.coord, full).pendingDetails).toBeUndefined()
    expect(byId("claude-sub:orphan1", full).turns).toHaveLength(1)
  })

  test("serves the board marked live, and rejects a range it cannot read", async () => {
    const html = await (await fetch(`${base}?from=${FROM.toISOString()}&to=${TO.toISOString()}`)).text()
    expect(html).toContain('id="graph-data" data-live="1"')
    expect(html).toContain('"blobs":{}')
    const bad = await fetch(`${base}graph.json?from=yesterday-ish`)
    expect(bad.status).toBe(400)
    const body: { error: string } = await bad.json()
    expect(body.error).toContain("yesterday-ish")
  })

  test("sends graphs without transcript text and serves each text on request", async () => {
    const q = `from=${FROM.toISOString()}&to=${TO.toISOString()}`
    const full: Graph = await (await fetch(`${base}graph.json?${q}`)).json()
    const light: Graph = await (await fetch(`${base}graph.json?${q}&blobs=0`)).json()
    expect(light.blobs).toEqual({})
    expect(light.sessions).toEqual(full.sessions)
    const key = light.edges.find((e) => e.kind === "dispatch")?.blob
    assert(key !== null && key !== undefined, "The dispatch must point to its body")
    const text = await fetch(`${base}blob/${encodeURIComponent(key)}`)
    expect(text.headers.get("content-type")).toContain("text/plain")
    expect(await text.text()).toBe("Build feature X")
    expect((await fetch(`${base}blob/not-a-key`)).status).toBe(404)
  })

  test("refuses a request whose Host is not this loopback address", async () => {
    const port = new URL(base).port
    const status = await new Promise<number | undefined>((resolve, reject) => {
      get(`${base}graph.json`, { headers: { host: `attacker.example:${port}` } }, (res) => {
        res.resume()
        resolve(res.statusCode)
      }).on("error", reject)
    })
    expect(status).toBe(403)
    expect((await fetch(`http://localhost:${port}/blob/not-a-key`)).status).toBe(404)
  })
})

describe("board filters", () => {
  test("a period keeps the overlapping turns, counts the cut ones, and drops edges sent outside it", () => {
    expect(byPeriod(graph, graph.range)).toBe(graph)
    const cut = byPeriod(graph, { from: "2026-12-11T10:30:00Z", to: "2026-12-11T12:00:00Z" })
    const coord = byId(ID.coord, cut)
    expect(coord.turns.map((t) => t.index)).toEqual([2])
    expect(coord.turnsBefore).toBe(2)
    const ids = new Set(cut.sessions.map((s) => s.id))
    for (const e of cut.edges) {
      expect(e.at >= "2026-12-11T10:30:00Z" && e.at <= "2026-12-11T12:00:00Z").toBe(true)
      expect(ids.has(e.from) && ids.has(e.to)).toBe(true)
    }
    expect(cut.edges.map((e) => e.kind)).toContain("worker_done")
    expect(cut.edges.map((e) => e.kind)).not.toContain("dispatch")
  })

  test("hiding a provider removes its sessions and every edge that touches them", () => {
    const noCodex = byProvider(graph, new Set(["codex"]))
    expect(noCodex.sessions.some((s) => s.provider === "codex")).toBe(false)
    expect(noCodex.edges.some((e) => e.from === ID.worker || e.to === ID.worker)).toBe(false)
    expect(noCodex.edges.some((e) => e.kind === "subagent")).toBe(true)
  })
})

describe("review fixes", () => {
  test("a bot folder whose name is a prefix of another does not claim its sessions", () => {
    expect(byId(ID.coord).subtitle).toBe("Tech Lead")
  })

  test("a Claude child inside the range is kept when its parent's turns are all before it", () => {
    const child = byId("claude-sub:orphan1")
    expect(child.parentId).toBeNull()
    expect(graph.edges.some((e) => e.from === child.id || e.to === child.id)).toBe(false)
  })

  test("history from turns before the range is carried into the first turn shown", () => {
    const coord = byId(ID.coord)
    const base = coord.base.reduce((n, p) => n + p.tokens, 0)
    // The left-out turn's final call: 10 + 1000 + 200 in context, 50 out.
    expect(coord.carriedIn).toBe(Math.max(0, 1260 - base))
  })

  test("an Orca journal turn keeps its completion time when the next prompt comes later", () => {
    const [first, second] = byId(ID.agy).turns
    assert(first && second, "The journal must have both turns")
    expect(first.endedAt).toBe("2026-12-11T10:25:00.000Z")
    expect(second.prompt).toBe("and the README")
  })

  test("keeps sessions from an Orca provider the board has no mark for", () => {
    const dir = path.join(root, "extra-provider")
    mkdirSync(dir)
    const db = new DatabaseSync(path.join(dir, "agent-session-domain.db"))
    try {
      db.exec("create table agent_session_records (session_id text primary key, record_json text not null)")
      db.prepare("insert into agent_session_records values (?, ?)").run(
        "demo",
        JSON.stringify({
          provider: "example-provider",
          createdAt: FROM.getTime(),
          updatedAt: TO.getTime(),
        }),
      )
    } finally {
      db.close()
    }
    const orca = new Orca(dir)
    try {
      expect(orca.listSessions(FROM, TO)).toMatchObject([{ id: "demo", provider: "example-provider" }])
    } finally {
      orca.close()
    }
  })

  test("single-session details use discovered IDs for native, child and journal sessions", async () => {
    const options = {
      from: FROM,
      to: TO,
      orcaDir: path.join(root, "orca"),
      botsDir: path.join(root, "bots"),
      orcaAssets: null,
      claudeRoots: [path.join(root, "claude")],
      codexRoots: [path.join(root, "codex")],
    }
    await Promise.all(
      [ID.coord, ID.agy, "claude-sub:sub1", "claude-sub:orphan1", `codex:${ID.codexChild}`].map(async (id) => {
        const detail = await collect({ ...options, sessionId: id })
        expect(detail.sessions.map((s) => s.id)).toEqual([id])
        expect(byId(id, detail).turns.map((t) => t.prompt)).toEqual(byId(id).turns.map((t) => t.prompt))
        expect(byId(id, detail).turns.map((t) => t.from)).toEqual(byId(id).turns.map((t) => t.from))
        expect(detail.edges).toEqual([])
      }),
    )
    const unknown = await collect({ ...options, sessionId: path.join(root, "claude") })
    expect(unknown.sessions).toEqual([])
  })

  test("a Claude child without agentId keeps its file identity when details arrive", async () => {
    const projects = path.join(root, "child-file-identity")
    const project = path.join(projects, "project")
    const at = "2026-12-11T10:20:00Z"
    jsonl(path.join(project, "parent.jsonl"), [claudeUser(at, "parent prompt", { sessionId: "parent" })])
    jsonl(path.join(project, "parent", "subagents", "agent-child.jsonl"), [
      claudeUser(at, "child prompt", { sessionId: "parent", isSidechain: true }),
    ])
    const options = {
      from: FROM,
      to: TO,
      orcaDir: path.join(root, "absent"),
      botsDir: path.join(root, "absent"),
      orcaAssets: null,
      claudeRoots: [projects],
      codexRoots: [],
    }
    const overview = await collect({ ...options, overview: true })
    const child = byId("claude-sub:child", overview)
    const detail = await collect({ ...options, sessionId: child.id })
    expect(detail.sessions.map((s) => s.id)).toEqual([child.id])
    expect(byId(child.id, detail).turns[0]?.prompt).toBe("child prompt")
    const full = await collect(options)
    expect(byId(child.id, full)).toMatchObject({ nativeId: child.nativeId, parentId: "claude:parent" })
  })

  test("overview links period-scoped Orca mail and Claude children without loading bodies or assigning turns", async () => {
    const sub = path.join(root, "claude", "-tmp-bot", ID.coordNative, "subagents", "agent-sub1.jsonl")
    await Deno.utime(sub, FROM, FROM)
    const headers = path.join(root, "header-only-orca")
    writeOrca(headers, path.join(root, "bots", "tech-lead"))
    const mailDb = new DatabaseSync(path.join(headers, "orchestration.db"))
    mailDb.exec("alter table messages drop column body")
    mailDb.exec("alter table tasks drop column spec")
    mailDb.prepare("insert into messages values (?, ?, ?, ?, ?, ?)").run(
      "alias-mail",
      "orca_session_id:resumed",
      "dispatch:ctx_1",
      "alias mail",
      "status",
      "2026-12-11 10:31:00",
    )
    mailDb.prepare("insert into messages values (?, ?, ?, ?, ?, ?)").run(
      "reply-to-items",
      "orca_session_id:resumed",
      "orca:items",
      "reply",
      "status",
      "2026-12-11 10:44:00",
    )
    mailDb.exec("update dispatch_contexts set assignee_orca_session_id = 'resumed-worker'")
    mailDb.close()
    const sessionDb = new DatabaseSync(path.join(headers, "agent-session-domain.db"))
    sessionDb.prepare("insert into agent_session_records values (?, ?)").run(
      "resumed",
      record("resumed", "claude", { sessionId: ID.coordNative }, {
        createdAt: FROM.getTime(),
        updatedAt: TO.getTime(),
      }),
    )
    sessionDb.prepare("insert into agent_session_records values (?, ?)").run(
      "resumed-worker",
      record("resumed-worker", "codex", { threadId: ID.workerThread }, {
        createdAt: FROM.getTime(),
        updatedAt: TO.getTime(),
      }),
    )
    sessionDb.close()
    const options = {
      from: FROM,
      to: TO,
      orcaDir: headers,
      botsDir: path.join(root, "bots"),
      orcaAssets: null,
      claudeRoots: [path.join(root, "claude")],
      codexRoots: [path.join(root, "codex")],
      overview: true,
    }
    const detail = await collect({ ...options, overview: false, sessionId: ID.coord })
    expect(byId(ID.coord, detail).turns[1]?.from).toBe(ID.worker)
    expect(detail.edges).toEqual([])
    expect(detail.warnings).toEqual([])
    const overview = await collect(options)
    for (const id of ["ctx_1", "m1", "m3", `subagent:${ID.coord}->claude-sub:sub1`]) {
      const full = graph.edges.find((edge) => edge.id === id)
      assert(full)
      expect(overview.edges.find((edge) => edge.id === id)).toMatchObject({
        kind: full.kind,
        from: full.from,
        to: full.to,
        subject: full.subject,
        fromTurn: null,
        toTurn: null,
        blob: null,
      })
    }
    expect(overview.edges.find((edge) => edge.id === "alias-mail")).toMatchObject({ from: ID.coord, to: ID.worker })
    expect(overview.edges.map((edge) => edge.id)).not.toContain("m4")
    expect(overview.blobs).toEqual({})
    expect(byId("orca:items", overview)).toMatchObject({
      startedAt: "2026-12-11T10:41:00Z",
      endedAt: "2026-12-11T10:44:00Z",
    })
    expect(byId("orca:items", overview).pendingDetails).toBeUndefined()
    expect(byId(ID.worker, overview)).toMatchObject({ parentId: ID.coord, role: "worker" })
    const restricted = await collect({ ...options, previewAccounts: new Set(["claude:default"] as const) })
    expect(restricted.edges.some((edge) => edge.from === ID.coord || edge.to === ID.coord)).toBe(false)
  })

  test("overview includes only eligible provider accounts", async () => {
    const homes = ["selected", "other"].map((name) => path.join(root, "preview-accounts", name, "projects"))
    const at = "2026-12-11T10:30:00Z"
    homes.forEach((projects, i) => {
      for (let n = 0; n < (i ? 6 : 1); n++) {
        const id = i ? `newer-${n}` : "selected"
        const file = path.join(projects, "project", `${id}.jsonl`)
        jsonl(file, [claudeUser(at, id, { sessionId: id })])
        const updated = new Date(i ? TO : at)
        Deno.utimeSync(file, updated, updated)
      }
    })
    const options = {
      from: FROM,
      to: TO,
      orcaDir: path.join(root, "absent"),
      botsDir: path.join(root, "absent"),
      orcaAssets: null,
      claudeRoots: homes,
      codexRoots: [],
    }
    const full = await collect(options)
    const selected = byId("claude:selected", full)
    assert(selected.account)
    const preview = await collect({ ...options, overview: true, previewAccounts: new Set([selected.account.id]) })
    expect(preview.sessions.map((s) => s.id)).toEqual([selected.id])
    expect(preview.sessions[0]?.account).toEqual(selected.account)
  })

  test("a newer journal alias retains the complete graph's canonical session ID in preview", async () => {
    const orcaDir = path.join(root, "preview-alias")
    writeOrca(orcaDir, path.join(root, "absent"))
    const db = new DatabaseSync(path.join(orcaDir, "agent-session-domain.db"))
    try {
      db.prepare("insert into agent_session_records values (?, ?)").run(
        "resumed",
        record("resumed", "antigravity", { nativeId: "agy-native" }, {
          createdAt: FROM.getTime(),
          updatedAt: TO.getTime(),
        }),
      )
      db.exec(`insert into journal_items (session_id, epoch, item_id, kind, message_role, sequence, payload_json)
        select 'resumed', epoch, item_id, kind, message_role, sequence, payload_json from journal_items`)
    } finally {
      db.close()
    }
    const options = {
      from: FROM,
      to: TO,
      orcaDir,
      botsDir: path.join(root, "absent"),
      orcaAssets: null,
      claudeRoots: [],
      codexRoots: [],
    }
    const full = await collect(options)
    const preview = await collect({ ...options, overview: true })
    expect(preview.sessions.filter((s) => s.nativeId === "agy-native").map((s) => s.id)).toEqual([
      byId(ID.agy, full).id,
    ])
    const detail = await collect({ ...options, sessionId: "resumed" })
    expect(detail.sessions.map((s) => s.id)).toEqual([ID.agy])
    expect(detail.sessions[0]?.turns).toEqual(byId(ID.agy, full).turns)
  })

  test("native-only overview includes large transcripts and marks provisional dates for full collection", async () => {
    const projects = path.join(root, "preview-projects")
    const add = (id: string, timestamp: string, modified: string) => {
      const file = path.join(projects, "sample", `${id}.jsonl`)
      jsonl(file, [claudeUser(timestamp, id, { sessionId: id })])
      const time = new Date(modified)
      Deno.utimeSync(file, time, time)
    }
    add("fresh", "2026-12-11T11:10:00Z", "2026-12-11T11:10:00Z")
    add("older", "2026-12-11T10:10:00Z", "2026-12-11T10:10:00Z")
    add("touched", "2026-12-09T09:00:00Z", "2026-12-11T11:50:00Z")
    add("future", "2026-12-12T11:00:00Z", "2026-12-12T11:00:00Z")
    add("large", "2026-12-11T11:55:00Z", "2026-12-11T11:55:00Z")
    const large = path.join(projects, "sample", "large.jsonl")
    await Deno.truncate(large, 8 * 1024 * 1024)
    const modified = new Date("2026-12-11T11:55:00Z")
    await Deno.utime(large, modified, modified)
    const codex = path.join(root, "overview-rollouts")
    const writeRollout = (date: Date) => {
      const hex = date.getTime().toString(16).padStart(12, "0")
      const id = `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000000`
      const day = date.toISOString().slice(0, 10)
      const file = path.join(codex, `rollout-${day}T00-00-00-${id}.jsonl`)
      jsonl(file, [])
      Deno.utimeSync(file, date, date)
      return `codex:${id}`
    }
    const recent = writeRollout(FROM)
    const future = writeRollout(new Date(TO.getTime() + 86_400_000))
    writeFileSync(
      path.join(codex, "session_index.jsonl"),
      "{malformed}\n" + lines([{ id: recent.slice("codex:".length), thread_name: "Indexed task" }]),
    )
    writeFileSync(
      path.join(projects, "sample", "sessions-index.json"),
      JSON.stringify({
        entries: [
          { sessionId: "fresh", summary: "Indexed conversation", projectPath: "/tmp/indexed-project" },
        ],
      }),
    )
    const preview = await collect({
      from: FROM,
      to: TO,
      overview: true,
      orcaDir: path.join(root, "absent"),
      botsDir: path.join(root, "absent"),
      orcaAssets: null,
      claudeRoots: [projects],
      codexRoots: [codex],
    })
    expect(byId(recent, preview).title).toBe("Indexed task")
    expect(byId("claude:fresh", preview)).toMatchObject({ title: "Indexed conversation", cwd: "/tmp/indexed-project" })
    expect(byId(recent, preview).startedAt).toBe(FROM.toISOString())
    expect(preview.sessions.map((s) => s.id)).not.toContain(future)
    expect(preview.sessions.map((s) => s.id)).toContain("claude:large")
    expect(byId("claude:fresh", preview)).toMatchObject({ pendingDetails: true, turns: [] })
    expect(byId("claude:touched", preview).pendingDetails).toBe(true)
  })

  test("an unreadable Orca store leaves the native transcripts and a warning", async () => {
    const broken = path.join(root, "broken-orca")
    mkdirSync(broken)
    new DatabaseSync(path.join(broken, "agent-session-domain.db")).close()
    const g = await collect({
      from: FROM,
      to: TO,
      orcaDir: broken,
      claudeRoots: [path.join(root, "claude")],
      codexRoots: [path.join(root, "codex")],
      botsDir: path.join(root, "bots"),
      orcaAssets: null,
    })
    expect(g.sessions.map((s) => s.id)).toContain(`claude:${ID.coordNative}`)
    expect(g.warnings.some((w) => w.startsWith("Orca sessions:"))).toBe(true)
  })

  test("Codex turns end where their own records end, keep reply-only turns, and keep bracketed prompts", () => {
    const s = parseCodex(
      "rollout-2026-12-11T19-00-00-01a00000-0000-7000-8000-00000000000a.jsonl",
      lines([
        { timestamp: "2026-12-11T10:00:00Z", type: "event_msg", payload: { type: "task_started", turn_id: "a" } },
        {
          timestamp: "2026-12-11T10:00:01Z",
          type: "response_item",
          payload: { type: "message", role: "user", content: [{ type: "input_text", text: "[urgent] Fix the test" }] },
        },
        {
          timestamp: "2026-12-11T10:01:00Z",
          type: "response_item",
          payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Fixed" }] },
        },
        { timestamp: "2026-12-11T13:00:00Z", type: "event_msg", payload: { type: "task_started", turn_id: "b" } },
        {
          timestamp: "2026-12-11T13:00:05Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "Only a reply was recorded" }],
          },
        },
      ]),
      new BlobStore(),
    )
    expect(s.turns.map((t) => [t.prompt, t.endedAt])).toEqual([
      ["[urgent] Fix the test", "2026-12-11T10:01:00Z"],
      ["", "2026-12-11T13:00:05Z"],
    ])
    expect(s.turns[1]?.reply).toBe("Only a reply was recorded")
  })

  test("a SKILL.md read under a long path is still a skill", () => {
    const deep = `/${"very-long-checkout-folder/".repeat(5)}skills/delta/SKILL.md`
    const s = parseClaude(
      "s.jsonl",
      lines([
        { type: "user", timestamp: "2026-12-11T10:00:00Z", message: { role: "user", content: "go" } },
        {
          type: "assistant",
          timestamp: "2026-12-11T10:00:01Z",
          message: { id: "m", content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: deep } }] },
        },
        {
          type: "user",
          timestamp: "2026-12-11T10:00:02Z",
          message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "# Delta" }] },
        },
      ]),
      new BlobStore(),
    )
    expect(s.turns[0]?.added.find((p) => p.kind === "skill")?.label).toBe("skill \u00b7 delta")
  })

  test("repeated injections fold only when their text matches", () => {
    const t = new TurnBuilder("2026-12-11T10:00:00Z")
    const part = (blob: string): ContextPart => ({ kind: "harness", label: "reminder", tokens: 5, blob })
    t.added.push(part("a"), part("a"), part("b"))
    expect(t.build(() => null).added.map((p) => [p.label, p.blob])).toEqual([
      ["reminder \u00d72", "a"],
      ["reminder", "b"],
    ])
  })

  test("range defaults to the last seven days and preserves a to-only range", () => {
    const { from, to } = range({})
    expect(to.getTime() - from.getTime()).toBe(7 * 24 * 60 * 60 * 1000)
    expect(range({ to: TO.toISOString() }).from.toISOString()).toBe("2026-12-10T12:00:00.000Z")
  })

  test("a day ends at its own local 23:59:59.999, and impossible dates or durations are refused", () => {
    const tz = process.env.TZ
    process.env.TZ = "America/New_York"
    try {
      for (const day of ["2026-11-01", "2026-03-08"]) {
        const end = parseTime(day, true)
        expect([end.getDate(), end.getHours(), end.getMinutes(), end.getMilliseconds()]).toEqual([
          Number(day.slice(8)),
          23,
          59,
          999,
        ])
      }
    } finally {
      if (tz === undefined) delete process.env.TZ
      else process.env.TZ = tz
    }
    expect(() => parseTime("2026-02-30", false)).toThrow("No such date")
    expect(() => range({ to: "2026-12-11T12:00:00Z", last: "2500000000h" })).toThrow("--last")
  })

  test("gta build writes the board and the graph owner-only, also over a wider existing file", () => {
    const out = path.join(root, "board.html")
    const json = path.join(root, "graph.json")
    writeFileSync(out, "old")
    chmodSync(out, 0o644)
    const run = gtaCommand([
      "build",
      "--from",
      FROM.toISOString(),
      "--to",
      TO.toISOString(),
      "--out",
      out,
      "--json",
      json,
    ]).outputSync()
    expect(run.code).toBe(0)
    expect(statSync(out).mode & 0o777).toBe(0o600)
    expect(statSync(json).mode & 0o777).toBe(0o600)
  })
})

describe("second review round", () => {
  test("a Codex child that has not recorded finishing gets its spawn edge but no return", () => {
    const child = `codex:${ID.codexChild}`
    expect(graph.edges.filter((e) => e.from === child || e.to === child).map((e) => e.kind)).toEqual(["subagent"])
  })

  test("a Codex thread is finished only until it starts another turn", () => {
    const meta = { timestamp: "2026-12-11T10:00:00Z", type: "session_meta", payload: { id: "t" } }
    const event = (at: string, type: "task_started" | "task_complete", turn: string) => ({
      timestamp: `2026-12-11T${at}Z`,
      type: "event_msg",
      payload: { type, turn_id: turn },
    })
    const done = [meta, event("10:00:01", "task_started", "a"), event("10:01:00", "task_complete", "a")]
    expect(parseCodex("r.jsonl", lines(done), new BlobStore()).finishedAt).toBe("2026-12-11T10:01:00Z")
    const resumed = [...done, event("10:05:00", "task_started", "b")]
    expect(parseCodex("r.jsonl", lines(resumed), new BlobStore()).finishedAt).toBeNull()
  })

  test("a SKILL.md read through the shell is still a skill", () => {
    const s = parseClaude(
      "s.jsonl",
      lines([
        { type: "user", timestamp: "2026-12-11T10:00:00Z", message: { role: "user", content: "go" } },
        {
          type: "assistant",
          timestamp: "2026-12-11T10:00:01Z",
          message: {
            id: "m",
            content: [
              { type: "tool_use", id: "t1", name: "Bash", input: { command: "cat /tmp/skills/delta/SKILL.md" } },
            ],
          },
        },
        {
          type: "user",
          timestamp: "2026-12-11T10:00:02Z",
          message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "# Delta" }] },
        },
      ]),
      new BlobStore(),
    )
    expect(s.turns[0]?.added.find((p) => p.kind === "skill")?.label).toBe("skill \u00b7 delta")
  })

  test("a listing's count leaves out its preamble", () => {
    expect(byId(ID.worker).base.find((p) => p.kind === "skills")?.label).toBe("skills (2)")
  })

  test("gta serve collects the page's period again when a text is not in its cache", async () => {
    const proc = gtaCommand(["serve", "--port", "0"]).spawn()
    try {
      const reader = proc.stdout.getReader()
      let out = ""
      while (!/board\s+(\S+)/.test(out)) {
        // deno-lint-ignore no-await-in-loop -- Read stdout in order until the server announces its URL.
        const { value, done } = await reader.read()
        if (done) throw new Error(`gta serve exited: ${out}`)
        out += new TextDecoder().decode(value)
      }
      const url = /board\s+(\S+)/.exec(out)?.[1]
      assert(url, "gta serve must print its board URL")
      const base = url
      const key = graph.edges.find((e) => e.kind === "dispatch")?.blob
      assert(key !== null && key !== undefined, "The dispatch must point to its body")
      // A fresh server holds no text yet.
      expect((await fetch(`${base}blob/${encodeURIComponent(key)}`)).status).toBe(404)
      const res = await fetch(
        `${base}blob/${encodeURIComponent(key)}?from=${FROM.toISOString()}&to=${TO.toISOString()}`,
      )
      expect(await res.text()).toBe("Build feature X")
    } finally {
      proc.kill()
      await proc.status
    }
  })
})

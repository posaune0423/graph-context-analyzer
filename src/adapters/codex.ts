// Codex rollouts: <CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<local time>-<thread id>.jsonl.
import type { ContextPart, PartKind } from "../lib/contract.ts"
import type { RawSession } from "../application/history.ts"
import { BlobStore, entries, item, listingItems, part, sectionItems, splitPart, toolResultPart } from "../lib/parts.ts"
import { cut, LIMITS } from "../lib/text.ts"
import {
  blockText,
  numberValue,
  parseFromHeader,
  promptPart,
  promptPreview,
  record,
  records,
  summarizeInput,
  textValue,
  type TranscriptInput,
  transcriptRecords,
  TurnBuilder,
} from "./transcript.ts"

type Entry = Record<string, unknown>

const BASE_KINDS = new Set<PartKind>([
  "system",
  "persona",
  "instructions",
  "skills",
  "tools",
  "mcp",
  "memory",
  "environment",
])

export const ROLLOUT_ID = /rollout-[\dT-]+-([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/

/** What a developer or context message part carries, judged by its opening; null means a real user prompt. */
function classify(store: BlobStore, text: string, role: "developer" | "user"): ContextPart | "skip" | null {
  const head = text.trimStart().slice(0, 200)
  const kind = (k: PartKind, label: string, opts?: Parameters<typeof part>[4]) => part(store, k, label, text, opts)
  if (head.startsWith("# AGENTS.md instructions for") || head.startsWith("<user_instructions>")) {
    const items = sectionItems(store, text, /^# (AGENTS\.md instructions for .+|[^\n]+\.md)$/gm)
    return splitPart(store, "instructions", (head.split("\n", 1)[0] ?? head).replace(/^# /, ""), text, items)
  }
  if (head.startsWith("<environment_context>")) return kind("environment", "environment context")
  if (head.startsWith("<permissions instructions>")) return kind("environment", "permissions")
  if (head.startsWith("<skills_instructions>")) {
    const items = listingItems(store, text)
    return items ? part(store, "skills", `skills (${entries(items)})`, null, { items }) : kind("skills", "skills")
  }
  if (head.startsWith("<tools>")) {
    const items = listingItems(store, text)
    return items
      ? part(store, "mcp", `tool namespaces (${entries(items)})`, null, { items })
      : kind("mcp", "tool namespaces")
  }
  if (head.startsWith("## Memory") || head.startsWith("<memory")) return kind("memory", "memory")
  if (/^You are .*(bot|agent) that runs in Orca/.test(head)) {
    return splitPart(store, "persona", "bot persona", text, sectionItems(store, text))
  }
  if (role === "developer" && head.startsWith("You are Codex")) return "skip" // base_instructions repeated
  // Developer text is always harness; from the user only what Orca or Codex inject, so "[urgent] Fix it" stays a prompt.
  if (role === "developer" || head.startsWith("[Orca") || /^<(turn_aborted|user_shell_command)\b/.test(head)) {
    const tag = /^<([\w-]+)/.exec(head)?.[1] ?? cut(head, 50)
    return kind("harness", tag, { limit: LIMITS.item })
  }
  return null // a real prompt
}

function toolsPart(store: BlobStore, tools: Entry[]): ContextPart {
  const items = tools.flatMap((t) =>
    t["type"] === "namespace" && Array.isArray(t["tools"])
      ? records(t["tools"]).map((n) =>
        item(
          store,
          `${t["name"]}.${n["name"]}`,
          `${n["description"] ?? ""}\n\n${JSON.stringify(n["parameters"] ?? n["format"] ?? {}, null, 1)}`,
        )
      )
      : [
        item(
          store,
          textValue(t["name"]) ?? "tool",
          `${t["description"] ?? ""}\n\n${JSON.stringify(t["parameters"] ?? {}, null, 1)}`,
        ),
      ]
  )
  return part(store, "tools", `tools (${items.length})`, null, { items })
}

/** Nested tool names inside a code-mode `exec` call, e.g. tools.exec_command(...). */
function nestedTools(input: string): string[] {
  return [...input.matchAll(/\btools\.(\w+)\s*\(/g)].flatMap(([, name]) => name === undefined ? [] : [name])
}

/** Find the directory immediately before each skill file, even in long code-mode payloads. */
function skillNames(input: string): string[] {
  const names: string[] = []
  const suffix = "/SKILL.md"
  let previousEnd = 0
  for (let at = input.indexOf(suffix); at >= 0; at = input.indexOf(suffix, at + suffix.length)) {
    let start = at
    while (start > previousEnd && /[\w.-]/.test(input.charAt(start - 1))) start--
    if (start < at) {
      names.push(input.slice(start, at))
      previousEnd = at + suffix.length
    }
  }
  return names
}

export function parseCodex(file: string, text: TranscriptInput, store: BlobStore): RawSession {
  const session: RawSession = {
    provider: "codex",
    nativeId: ROLLOUT_ID.exec(file)?.[1] ?? file,
    source: file,
    cwd: null,
    model: null,
    title: null,
    base: [],
    turns: [],
    spawns: [],
    returns: [],
    parentNativeId: null,
    subtitle: null,
  }
  const done: ReturnType<TurnBuilder["build"]>[] = []
  let turn = null as TurnBuilder | null // assigned in closures, so TS must not narrow it to null
  let turnId: string | null = null
  let replied = false
  let window: number | null = null
  let sawUsageRecords = false
  const calls = new Map<string, { label: string; skills: string[] }>()
  const finish = () => {
    if (turn) done.push(turn.build(toolResultPart))
    turn = null
  }
  const current = (at: string) => {
    turn ??= new TurnBuilder(at)
    turn.window = window
    return turn
  }
  const addContext = (p: ContextPart, at: string) => {
    if (!replied && BASE_KINDS.has(p.kind)) session.base.push(p)
    else current(at).added.push(p)
  }

  for (const e of transcriptRecords(text, "codex")) {
    const at = textValue(e["timestamp"]) ?? turn?.endedAt ?? ""
    const p = record(e["payload"])
    const turnKey = textValue(p["turn_id"])
    const kind = textValue(p["type"])
    // A record that opens the next turn must not stretch the current one.
    const opensTurn = (e["type"] === "turn_context" && turnKey && turnKey !== turnId) ||
      (e["type"] === "event_msg" && (kind === "task_started" || kind === "turn_started") && turnKey !== turnId)
    if (!opensTurn) turn?.touch(at)

    if (e["type"] === "session_meta") {
      session.nativeId = textValue(p["id"]) ?? session.nativeId
      session.cwd = textValue(p["cwd"]) ?? null
      window = numberValue(p["context_window"]) ?? window
      const spawn = record(record(p["source"])["subagent"])["thread_spawn"]
      if (spawn) {
        const child = record(spawn)
        session.parentNativeId = textValue(child["parent_thread_id"]) ?? null
        session.subtitle = [child["agent_nickname"], child["agent_role"]].filter(Boolean).join(" \u00b7 ") || null
        session.title = textValue(child["agent_path"]) ?? null
      }
      const base = textValue(record(p["base_instructions"])["text"]) ?? textValue(p["instructions"])
      if (base) session.base.push(splitPart(store, "system", "base instructions", base, sectionItems(store, base)))
      continue
    }
    if (e["type"] === "turn_context") {
      session.model = textValue(p["model"]) ?? session.model
      session.cwd ??= textValue(p["cwd"]) ?? null
      if (turnKey && turnKey !== turnId) {
        if (turnId) finish()
        turnId = turnKey
      }
      continue
    }
    if (e["type"] === "event_msg" && (kind === "task_complete" || kind === "turn_complete")) session.finishedAt = at
    if (e["type"] === "event_msg" && (kind === "task_started" || kind === "turn_started")) {
      if (!turnKey || turnKey !== turnId) {
        finish()
        turnId = turnKey ?? null
      }
      session.finishedAt = null
      window = numberValue(p["model_context_window"]) ?? window
      current(at)
      continue
    }
    if (e["type"] === "token_usage_record" && p["usage"]) {
      sawUsageRecords = true
      replied = true
      const u = record(p["usage"])
      const cacheRead = numberValue(u["cached_input_tokens"]) ?? 0
      const cacheWrite = numberValue(u["cache_write_input_tokens"]) ?? 0
      current(at).call(textValue(p["response_id"]) ?? `${at}:${done.length}`, {
        input: Math.max(0, (numberValue(u["input_tokens"]) ?? 0) - cacheRead - cacheWrite),
        cacheRead,
        cacheWrite,
        output: numberValue(u["output_tokens"]) ?? 0,
      })
      session.model = textValue(p["model"]) ?? session.model
      continue
    }
    if (e["type"] === "event_msg" && kind === "token_count") {
      const info = record(p["info"])
      window = numberValue(info["model_context_window"]) ?? window
      if (!sawUsageRecords && info["last_token_usage"]) {
        const u = record(info["last_token_usage"])
        replied = true
        const cacheRead = numberValue(u["cached_input_tokens"]) ?? 0
        current(at).call(`${at}:${done.length}`, {
          input: Math.max(0, (numberValue(u["input_tokens"]) ?? 0) - cacheRead),
          cacheRead,
          cacheWrite: 0,
          output: numberValue(u["output_tokens"]) ?? 0,
        })
      }
      continue
    }
    if (e["type"] !== "response_item") continue

    if (kind === "additional_tools" && Array.isArray(p["tools"])) {
      addContext(toolsPart(store, records(p["tools"])), at)
      continue
    }
    if (kind === "message") {
      const texts = records(p["content"]).flatMap((c) => {
        const text = textValue(c["text"])
        return text?.trim() ? [text] : []
      })
      if (p["role"] === "assistant") {
        const last = texts.at(-1)
        if (last) current(at).reply = cut(last, LIMITS.reply)
        continue
      }
      for (const t of texts) {
        const ctx = classify(store, t, p["role"] === "developer" ? "developer" : "user")
        if (ctx === "skip") continue
        if (ctx) {
          addContext(ctx, at)
          continue
        }
        const from = parseFromHeader(t)
        const tb = current(at)
        if (tb.prompt) {
          // A second prompt inside one turn is the person steering it.
          tb.added.push(promptPart(store, t, "follow-up"))
          continue
        }
        tb.prompt = promptPreview(t)
        tb.fromHandle = from?.handle ?? null
        tb.added.push(promptPart(store, t))
      }
      continue
    }
    if (kind === "agent_message") {
      // Mail between Codex agents; the payload itself is usually encrypted.
      const parts = records(p["content"])
      const body = parts.map((c) => c["text"] ?? "").join("")
      const text = parts.some((c) => c["type"] === "encrypted_content") ? `${body}(payload encrypted)` : body
      const tb = current(at)
      tb.prompt ||= promptPreview(text)
      tb.added.push(part(store, "message", `from ${p["author"] ?? "agent"}`, text, { limit: LIMITS.prompt }))
      continue
    }
    if (
      kind === "function_call" ||
      kind === "custom_tool_call" ||
      kind === "local_shell_call" ||
      kind === "web_search_call"
    ) {
      const t = current(at)
      const name = textValue(p["name"]) ?? kind.replace(/_call$/, "")
      const raw = typeof p["input"] === "string"
        ? p["input"]
        : typeof p["arguments"] === "string"
        ? p["arguments"]
        : JSON.stringify(p["action"] ?? p["arguments"] ?? {})
      const nested = nestedTools(raw)
      for (const n of nested.length ? nested : [name]) t.tool(nested.length ? `${name}:${n}` : n)
      let parsed: unknown = raw
      try {
        parsed = JSON.parse(raw)
      } catch {
        /* code-mode input is JavaScript, not JSON */
      }
      const label = typeof parsed === "object" ? summarizeInput(name, parsed) : `${name} \u00b7 ${cut(raw, 80)}`
      calls.set(textValue(p["call_id"] ?? p["id"]) ?? "", {
        label,
        skills: skillNames(raw),
      })
      continue
    }
    if (kind === "function_call_output" || kind === "custom_tool_call_output") {
      const t = current(at)
      const call = calls.get(textValue(p["call_id"]) ?? "")
      const out = typeof p["output"] === "string"
        ? p["output"]
        : blockText(record(p["output"])["content"] ?? p["output"])
      if (call?.skills.length) {
        t.added.push(
          part(store, "skill", `skill \u00b7 ${[...new Set(call.skills)].join(", ")}`, out, { limit: LIMITS.skill }),
        )
      } else {
        t.results.push(item(store, call?.label ?? "tool result", out, { limit: LIMITS.result }))
      }
    }
  }
  finish()
  session.turns = done.filter((t) => t.prompt || t.reply || t.usage || t.added.length)
  return session
}

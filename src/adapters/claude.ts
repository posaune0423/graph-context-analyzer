// Claude Code transcripts: <config>/projects/<cwd-slug>/<session>.jsonl and <session>/subagents/agent-<id>.jsonl.
import type { RawSession } from "../application/history.ts"
import path from "node:path"
import type { ContextPart, PartKind } from "../lib/contract.ts"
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
  TurnBuilder,
} from "./transcript.ts"

type Entry = Record<string, unknown>

function lines(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((line) => typeof line === "string") : []
}

/** Kinds that describe the session itself; seen before the first reply they belong to the base context. */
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

const REMINDER = /<system-reminder>([\s\S]*?)<\/system-reminder>/g

/** Split CLAUDE.md-style reminders into parts by what they carry. */
function reminderParts(store: BlobStore, text: string): ContextPart[] {
  if (/Contents of .*(CLAUDE|AGENTS|GEMINI)\.md/.test(text)) {
    const items = sectionItems(store, text, /^Contents of (.+?)(?: \(.*\))?:$/gm)
    return [splitPart(store, "instructions", "instructions (reminder)", text, items)]
  }
  if (/skills are available/i.test(text)) {
    const items = listingItems(store, text)
    return [
      items
        ? part(store, "skills", `skills (${entries(items)})`, null, { items })
        : part(store, "skills", "skill listing", text),
    ]
  }
  return [part(store, "harness", cut(text, 60) || "reminder", text, { limit: LIMITS.item })]
}

function attachmentParts(store: BlobStore, a: Entry): ContextPart[] {
  const type = textValue(a["type"])
  switch (type) {
    case "instructions": {
      const files = records(a["files"])
      const memory = files.filter((f) => f["type"] === "AutoMem")
      const rules = files.filter((f) => f["type"] !== "AutoMem")
      const label = (f: Entry) => `${f["type"] ?? "file"} \u00b7 ${f["path"]}`
      return [
        rules.length
          ? part(store, "instructions", "instruction files", null, {
            items: rules.map((f) => item(store, label(f), textValue(f["content"]) ?? "")),
          })
          : null,
        memory.length
          ? part(store, "memory", "memory", null, {
            items: memory.map((f) => item(store, label(f), textValue(f["content"]) ?? "")),
          })
          : null,
      ].filter((p) => p !== null)
    }
    case "skill_listing": {
      const text = String(a["content"] ?? "")
      const items = listingItems(store, text)
      return [
        items
          ? part(store, "skills", `skills (${entries(items)})`, null, { items })
          : part(store, "skills", "skills", text),
      ]
    }
    case "mcp_instructions_delta": {
      const names = lines(a["addedNames"])
      const blocks = lines(a["addedBlocks"])
      if (!blocks.length) return []
      return [
        part(store, "mcp", `MCP instructions (${blocks.length})`, null, {
          items: blocks.map((b, i) => item(store, names[i] ?? `server ${i + 1}`, b)),
        }),
      ]
    }
    case "deferred_tools_delta": {
      const names = lines(a["addedLines"] ?? a["addedNames"])
      return names.length ? [part(store, "tools", `deferred tool names (${names.length})`, names.join("\n"))] : []
    }
    case "agent_listing_delta": {
      const names = lines(a["addedLines"])
      return names.length ? [part(store, "harness", "agent types", names.join("\n"))] : []
    }
    case "environment":
      return [part(store, "environment", "environment", JSON.stringify(a["snapshot"] ?? a, null, 1))]
    case "session_context": {
      const ctx = record(a["context"])
      return [
        part(store, "environment", "session context", null, {
          items: Object.entries(ctx).map(([k, v]) => item(store, k, String(v))),
        }),
      ]
    }
    case "date":
    case "model":
      return [part(store, "environment", type, String(a["date"] ?? a["text"] ?? a["identity"] ?? ""))]
    case "hook_success":
    case "hook_additional_context": {
      const text = blockText(a["content"])
      return text.trim()
        ? [
          part(store, "hook", `hook \u00b7 ${a["hookName"] ?? a["hookEvent"] ?? "output"}`, text, {
            limit: LIMITS.item,
          }),
        ]
        : []
    }
    default: {
      const text = typeof a["text"] === "string" ? a["text"] : typeof a["content"] === "string" ? a["content"] : ""
      return text.trim() ? [part(store, "harness", type ?? "attachment", text, { limit: LIMITS.item })] : []
    }
  }
}

function snapshotParts(store: BlobStore, s: Entry, have: { system: boolean; tools: boolean }): ContextPart[] {
  const out: ContextPart[] = []
  if (!have.system && s["systemPrompt"]) {
    const text = Array.isArray(s["systemPrompt"]) ? s["systemPrompt"].join("\n\n") : String(s["systemPrompt"])
    out.push(splitPart(store, "system", "system prompt", text, sectionItems(store, text)))
    have.system = true
  }
  const tools = records(s["tools"])
  if (!have.tools && tools.length) {
    const items = tools.map((t) =>
      item(
        store,
        textValue(t["name"]) ?? "tool",
        `${t["description"] ?? ""}\n\n${JSON.stringify(t["input_schema"] ?? t["inputSchema"] ?? {}, null, 1)}`,
      )
    )
    out.push(part(store, "tools", `tools (${items.length})`, null, { items }))
    have.tools = true
  }
  return out
}

/** Parse one Claude Code transcript (main or subagent). */
export function parseClaude(file: string, text: string, store: BlobStore): RawSession {
  const session: RawSession = {
    provider: "claude",
    nativeId: path.basename(file, ".jsonl").replace(/^agent-/, ""),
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
  let replied = false
  const have = { system: false, tools: false }
  const toolUses = new Map<string, { name: string; label: string; skill: string | null }>()
  const spawns: RawSession["spawns"] = []
  const returns: RawSession["returns"] = []
  const finish = () => {
    if (turn) done.push(turn.build(toolResultPart))
    turn = null
  }
  const current = (at: string) => (turn ??= new TurnBuilder(at))
  const addContext = (parts: ContextPart[], at: string) => {
    for (const p of parts) {
      if (!replied && BASE_KINDS.has(p.kind)) session.base.push(p)
      else current(at).added.push(p)
    }
  }
  const startTurn = (at: string, prompt: string, fromHandle: string | null) => {
    finish()
    turn = new TurnBuilder(at)
    turn.prompt = promptPreview(prompt)
    turn.fromHandle = fromHandle
    turn.added.push(promptPart(store, prompt))
  }

  for (const line of text.split("\n")) {
    // Request mirrors are large and repeat what the other entries already say.
    if (!line || line.startsWith('{"type":"api-request') || line.startsWith('{"type":"data-flow')) continue
    let e: Entry
    try {
      e = record(JSON.parse(line))
    } catch {
      continue
    }
    const at = textValue(e["timestamp"]) ?? turn?.endedAt ?? ""
    if (e["type"] === "ai-title" || e["type"] === "summary") {
      session.title ??= textValue(e["aiTitle"] ?? e["summary"]) ?? null
    }
    const id = textValue(e["agentId"] || e["sessionId"])
    if (id) session.nativeId = id
    session.cwd ??= textValue(e["cwd"]) ?? null

    if (e["type"] === "attachment" && e["attachment"]) {
      const attachment = record(e["attachment"])
      if (attachment["type"] === "prompt_snapshot") session.base.push(...snapshotParts(store, attachment, have))
      else addContext(attachmentParts(store, attachment), at)
      turn?.touch(at)
      continue
    }

    if (e["type"] === "assistant" && e["message"]) {
      replied = true
      const t = current(at)
      t.touch(at)
      const m = record(e["message"])
      const model = textValue(m["model"])
      if (model && model !== "<synthetic>") session.model = model
      if (m["usage"]) {
        const u = record(m["usage"])
        t.call(textValue(m["id"] ?? e["requestId"] ?? e["uuid"]), {
          input: numberValue(u["input_tokens"]) ?? 0,
          cacheRead: numberValue(u["cache_read_input_tokens"]) ?? 0,
          cacheWrite: numberValue(u["cache_creation_input_tokens"]) ?? 0,
          output: numberValue(u["output_tokens"]) ?? 0,
        })
      }
      for (const b of records(m["content"])) {
        const text = textValue(b["text"])
        if (b["type"] === "text" && text?.trim()) t.reply = cut(text, LIMITS.reply)
        const tool = textValue(b["name"])
        if (b["type"] === "tool_use" && tool) {
          const input = record(b["input"])
          const name = tool === "Skill" && input["skill"] ? `Skill:${input["skill"]}` : tool
          t.tool(name)
          // The skill name comes from the full path: the display label is clipped and may lose "SKILL.md".
          const source = String(input["file_path"] ?? input["path"] ?? input["command"] ?? input["cmd"] ?? "")
          const skill = /\/([\w.-]+)\/SKILL\.md\b/.exec(source)?.[1] ?? null
          const id = textValue(b["id"])
          toolUses.set(id ?? "", { name, label: summarizeInput(tool, b["input"]), skill })
          if ((tool === "Agent" || tool === "Task") && id) spawns.push({ toolUseId: id, turn: done.length, at })
        }
      }
      continue
    }

    if (e["type"] !== "user" || !e["message"]) continue
    const content = record(e["message"])["content"]
    const blocks: Entry[] = typeof content === "string" ? [{ type: "text", text: content }] : records(content)

    if (blocks.some((b) => b["type"] === "tool_result")) {
      const t = current(at)
      t.touch(at)
      for (const b of blocks.filter((b) => b["type"] === "tool_result")) {
        const id = textValue(b["tool_use_id"])
        const use = toolUses.get(id ?? "")
        const out = blockText(b["content"])
        if (use?.skill) t.added.push(part(store, "skill", `skill \u00b7 ${use.skill}`, out, { limit: LIMITS.skill }))
        else t.results.push(item(store, use?.label ?? "tool result", out, { limit: LIMITS.result }))
        const async = record(e["toolUseResult"])["status"] === "async_launched"
        if (id && spawns.some((s) => s.toolUseId === id) && !async) {
          returns.push({ toolUseId: id, turn: done.length, at })
        }
      }
      continue
    }

    const whole = blocks.map((b) => b["text"] ?? "").join("\n")
    if (e["isMeta"]) {
      const skill = /^Base directory for this skill: (.+)$/m.exec(whole)?.[1]
      if (skill) {
        current(at).added.push(
          part(store, "skill", `skill \u00b7 ${path.basename(skill.trim())}`, whole, { limit: LIMITS.skill }),
        )
      } else addContext(reminderParts(store, whole), at)
      continue
    }
    if (e["isCompactSummary"]) {
      current(at).added.push(part(store, "harness", "compact summary", whole, { limit: LIMITS.base }))
      continue
    }
    const reminders = [...whole.matchAll(REMINDER)].flatMap(([, reminder]) =>
      reminder === undefined ? [] : [reminder.trim()]
    )
    const prompt = whole.replace(REMINDER, "").trim()
    if (/^<local-command-(caveat|stdout|stderr)>/.test(prompt)) {
      current(at).added.push(part(store, "harness", "local command", prompt, { limit: LIMITS.item }))
      continue
    }
    if (prompt) {
      const from = parseFromHeader(prompt)
      startTurn(at, prompt, from?.handle ?? null)
      const notice = /<tool-use-id>([^<]+)<\/tool-use-id>/.exec(prompt)?.[1]
      if (notice && spawns.some((s) => s.toolUseId === notice)) {
        returns.push({ toolUseId: notice, turn: done.length, at })
      }
    }
    for (const r of reminders) addContext(reminderParts(store, r), at)
  }
  finish()
  session.turns = done
  session.spawns = spawns
  session.returns = returns
  return session
}

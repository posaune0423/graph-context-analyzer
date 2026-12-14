import type { Buffer } from "node:buffer"
import type { ContextPart, PartItem } from "../lib/contract.ts"
import type { RawTurn } from "../application/history.ts"
import { BlobStore, item, part } from "../lib/parts.ts"
import { cut, LIMITS } from "../lib/text.ts"

export type TranscriptInput = string | Buffer

const API_REQUEST = '{"type":"api-request'
const DATA_FLOW = '{"type":"data-flow'

/** Decode a record at a time so a large UTF-8 transcript never needs one full UTF-16 string. */
export function* transcriptRecords(
  input: TranscriptInput,
  provider: "claude" | "codex",
): Generator<Record<string, unknown>> {
  let end = -1
  for (let start = 0; start < input.length; start = end + 1) {
    end = typeof input === "string" ? input.indexOf("\n", start) : Uint8Array.prototype.indexOf.call(input, 10, start)
    if (end === -1) end = input.length
    if (start === end) continue
    if (provider === "claude") {
      // Request mirrors repeat other records. Only their ASCII header needs decoding.
      const headEnd = start + API_REQUEST.length
      const head = typeof input === "string" ? input.slice(start, headEnd) : input.toString("latin1", start, headEnd)
      if (head.startsWith(API_REQUEST) || head.startsWith(DATA_FLOW)) continue
    }
    const line = typeof input === "string" ? input.slice(start, end) : input.toString("utf8", start, end)
    let entry: unknown
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    yield record(entry)
  }
}

/** Fields used by the adapters come from versioned on-disk records. */
export function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object"
}

export function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

export function textValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

export function numberValue(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined
}

export function summarizeInput(name: string, input: unknown): string {
  if (!isRecord(input)) return name
  const pick = input["command"] ??
    input["cmd"] ??
    input["file_path"] ??
    input["path"] ??
    input["pattern"] ??
    input["skill"] ??
    input["description"] ??
    input["url"] ??
    input["query"]
  const detail = typeof pick === "string" ? pick : Object.values(input).find((v) => typeof v === "string")
  return detail ? `${name} \u00b7 ${cut(String(detail), 80)}` : name
}

export function blockText(content: unknown): string {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    return content.map((b: unknown) => (typeof b === "string" ? b : (record(b)["text"] ?? ""))).join("\n")
  }
  return ""
}

/** Accumulates one turn while a parser walks a transcript. */
export class TurnBuilder {
  startedAt: string
  endedAt: string
  prompt = ""
  fromHandle: string | null = null
  reply = ""
  added: ContextPart[] = []
  results: PartItem[] = []
  private toolCounts = new Map<string, number>()
  private calls = new Map<
    string | undefined,
    { context: number; input: number; cacheRead: number; cacheWrite: number; output: number }
  >()
  window: number | null = null

  constructor(at: string) {
    this.startedAt = at
    this.endedAt = at
  }

  touch(at: string | undefined): void {
    if (at && at > this.endedAt) this.endedAt = at
  }

  tool(name: string): void {
    this.toolCounts.set(name, (this.toolCounts.get(name) ?? 0) + 1)
  }

  /** Record one model call; repeated ids (one per content block) count once. */
  call(id: string | undefined, u: { input: number; cacheRead: number; cacheWrite: number; output: number }): void {
    this.calls.set(id, { ...u, context: u.input + u.cacheRead + u.cacheWrite })
  }

  hasCalls(): boolean {
    return this.calls.size > 0
  }

  build(resultPart: (items: PartItem[]) => ContextPart | null): RawTurn {
    const calls = [...this.calls.values()]
    const peak = calls.reduce<(typeof calls)[number] | null>((a, c) => (!a || c.context > a.context ? c : a), null)
    const last = calls.at(-1)
    const tools = [...this.toolCounts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count)
    const results = resultPart(this.results)
    const output = calls.reduce((s, c) => s + c.output, 0)
    const added = mergeRepeats(results ? [...this.added, results] : this.added)
    if (output) added.push({ kind: "output", label: "model output", tokens: output, blob: null })
    return {
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      prompt: this.prompt,
      fromHandle: this.fromHandle,
      reply: this.reply,
      tools,
      usage: peak
        ? {
          requests: calls.length,
          peak: peak.context,
          input: peak.input,
          cacheRead: peak.cacheRead,
          cacheWrite: peak.cacheWrite,
          output,
          window: this.window,
          after: last ? last.context + last.output : 0,
        }
        : null,
      added,
    }
  }
}

/** Fold repeated small injections (the same reminder every call) into one part with a count. */
function mergeRepeats(parts: ContextPart[]): ContextPart[] {
  const out: ContextPart[] = []
  const seen = new Map<string, { part: ContextPart; n: number; label: string }>()
  for (const p of parts) {
    const key = `${p.kind}\u0000${p.label}\u0000${p.blob}` // same text only: distinct reminders stay separate
    const prev = p.items ? undefined : seen.get(key)
    if (prev) {
      prev.n += 1
      prev.part.tokens += p.tokens
      prev.part.label = `${prev.label} \u00d7${prev.n}`
      continue
    }
    const copy = { ...p }
    if (!p.items) seen.set(key, { part: copy, n: 1, label: p.label })
    out.push(copy)
  }
  return out
}

const TASK_MARK = "\n=== TASK ===\n"

/** Row preview of a prompt: agent mail drops its "\u2500\u2500\u2500\u2500 From:" header, a dispatch its worker preamble. */
export function promptPreview(text: string): string {
  const task = text.indexOf(TASK_MARK)
  if (task >= 0) return cut(text.slice(task + TASK_MARK.length))
  if (text.startsWith("<task-notification>")) {
    const tag = (name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]
    return cut(`task notification: ${tag("summary") ?? tag("status") ?? ""}`)
  }
  return cut(parseFromHeader(text) ? text.trimStart().split("\n").slice(1).join("\n") : text)
}

/** The prompt as a context part; an Orca dispatch splits into its worker preamble and the task. */
export function promptPart(store: BlobStore, text: string, label?: string): ContextPart {
  const kind = parseFromHeader(text) || text.includes(TASK_MARK) ? "message" : "prompt"
  const task = text.indexOf(TASK_MARK)
  if (task < 0) {
    return part(store, kind, label ?? (kind === "message" ? "agent message" : "prompt"), text, { limit: LIMITS.prompt })
  }
  const items = [
    item(store, "Orca worker preamble", text.slice(0, task), { limit: LIMITS.prompt }),
    item(store, "task", text.slice(task + 1), { limit: LIMITS.prompt }),
  ]
  return part(store, kind, label ?? "dispatch", null, { items })
}

/** Orca prefixes agent mail with "\u2500\u2500\u2500\u2500 From: NAME (handle) (type) \u2500\u2500\u2500\u2500". */
export function parseFromHeader(text: string): { handle: string; type: string } | null {
  const first = text.trimStart().split("\n", 1)[0]
  if (!first?.startsWith("\u2500\u2500\u2500\u2500 From:")) return null
  const m = /\(([^()\s]+)\) \(([a-z_]+)\) \u2500+\s*$/.exec(first)
  const [, handle, type] = m ?? []
  return handle !== undefined && type !== undefined ? { handle: handle.toLowerCase(), type } : null
}

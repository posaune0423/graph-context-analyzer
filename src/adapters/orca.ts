// Orca's own stores: agent-session-domain.db (sessions + normalized journal) and orchestration.db (mail, dispatches).
import { existsSync } from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { EdgeKind, Provider } from "../lib/contract.ts"
import type { RawSession } from "../application/history.ts"
import { BlobStore, item, part, toolResultPart } from "../lib/parts.ts"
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

function requiredText(row: Record<string, unknown>, column: string): string {
  const value = textValue(row[column])
  if (value === undefined) throw new Error(`Missing text in Orca column ${column}`)
  return value
}

export type OrcaSession = {
  id: string
  provider: Provider
  nativeId: string | null
  accountHome: string | null
  cwd: string | null
  title: string | null
  model: string | null
  createdAt: number
  updatedAt: number
}

export type RawEdge = {
  id: string
  kind: EdgeKind
  from: string | null // resolved session id, "orca:items", or "native:<provider>:<id>"
  to: string | null
  at: string
  subject: string
  body: string
}

const MAIL_KINDS = [
  "worker_done",
  "status",
  "question",
  "handoff",
  "escalation",
  "merge_ready",
  "decision_gate",
] as const satisfies readonly EdgeKind[]

/** SQLite's datetime('now') text is UTC without a zone; ISO strings pass through. */
export function sqlTime(value: string): string {
  return /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/.test(value) ? `${value.replace(" ", "T")}Z` : value
}

function open(file: string): DatabaseSync | null {
  return existsSync(file) ? new DatabaseSync(file, { readOnly: true }) : null
}

export class Orca {
  readonly sessions: DatabaseSync | null
  readonly orchestration: DatabaseSync | null

  constructor(dir: string) {
    this.sessions = open(path.join(dir, "agent-session-domain.db"))
    try {
      // Journal rows occupy scattered pages in large stores. Let SQLite read them through the OS page cache.
      this.sessions?.exec("PRAGMA mmap_size = 2147483648")
      this.orchestration = open(path.join(dir, "orchestration.db"))
    } catch (err) {
      this.sessions?.close()
      throw err
    }
  }

  /** Sessions whose lifetime overlaps the range. */
  listSessions(from: Date, to: Date): OrcaSession[] {
    if (!this.sessions) return []
    const rows = this.sessions
      .prepare(
        `select session_id, record_json from agent_session_records
         where json_valid(record_json)
           and json_extract(record_json, '$.updatedAt') >= ?1
           and json_extract(record_json, '$.createdAt') <= ?2`,
      )
      .all(from.getTime(), to.getTime())
    return rows.flatMap((r) => {
      const rec = record(JSON.parse(requiredText(r, "record_json")))
      const provider = rec["provider"] === "opencode2" ? "opencode" : textValue(rec["provider"])
      const createdAt = numberValue(rec["createdAt"])
      const updatedAt = numberValue(rec["updatedAt"])
      if (provider === undefined || createdAt === undefined || updatedAt === undefined) return []
      const handle = record(records(rec["providerHandleChain"]).at(-1)?.["handle"])
      const workspace = textValue(record(rec["location"])["workspaceId"]) ?? ""
      const accountHome = textValue(record(rec["accountHome"])["path"]) || null
      return [{
        id: requiredText(r, "session_id"),
        provider,
        nativeId: textValue(handle["sessionId"] ?? handle["threadId"] ?? handle["nativeId"]) ?? null,
        accountHome,
        cwd: textValue(rec["launchDirectory"]) ?? workspace.split("::")[1] ?? null,
        title: textValue(rec["conversationName"]) ?? null,
        model: textValue(record(rec["options"])["model"]) ?? null,
        createdAt,
        updatedAt,
      }]
    })
  }

  /** Turns from Orca's normalized journal, for providers whose own transcript this skill cannot read. */
  journalSession(s: OrcaSession, store: BlobStore): RawSession | null {
    if (!this.sessions) return null
    const epoch = this.sessions.prepare("select epoch from journal_chat_state where session_id = ?").get(s.id)
      ?.["epoch"]
    const epochFilter = epoch === null || epoch === undefined ? [] : [epoch]
    const items = this.sessions
      .prepare(
        `select kind, message_role, payload_json from journal_items
         where session_id = ? ${epochFilter.length ? "and epoch = ?" : ""} and hidden = 0 and root = 1
         order by sequence, sequence_index, ordinal`,
      )
      .all(s.id, ...epochFilter)
    if (!items.length) return null
    const done: ReturnType<TurnBuilder["build"]>[] = []
    let turn: TurnBuilder | null = null
    const iso = (ms: number | undefined) =>
      ms ? new Date(ms).toISOString() : (turn?.endedAt ?? new Date(s.createdAt).toISOString())
    const current = (at: string) => (turn ??= new TurnBuilder(at))
    for (const row of items) {
      const payload = record(JSON.parse(requiredText(row, "payload_json")))
      const body = record(payload["body"])
      const at = iso(numberValue(payload["observedAt"]))
      const startsTurn = row["kind"] === "message" && row["message_role"] === "user"
      // A new prompt ends the previous turn; its time must not stretch that turn.
      if (!startsTurn) turn?.touch(at)
      if (startsTurn) {
        const text = blockText(body["blocks"])
        if (turn) done.push(turn.build(toolResultPart))
        turn = new TurnBuilder(at)
        const from = parseFromHeader(text)
        turn.prompt = promptPreview(text)
        turn.fromHandle = from?.handle ?? null
        turn.added.push(promptPart(store, text))
      } else if (row["kind"] === "message" && row["message_role"] === "assistant") {
        const text = blockText(body["blocks"])
        if (text.trim()) current(at).reply = cut(text, LIMITS.reply)
      } else if (row["kind"] === "message" && row["message_role"] === "system") {
        const text = blockText(body["blocks"])
        if (text.trim()) current(at).added.push(part(store, "harness", cut(text, 50), text, { limit: LIMITS.item }))
      } else if (row["kind"] === "tool-call") {
        const t = current(at)
        const name = textValue(body["name"] ?? body["toolName"]) ?? "tool"
        t.tool(name)
        const out = record(body["output"])
        const bytes = typeof out["byteLength"] === "number" ? out["byteLength"] : String(out["head"] ?? "").length
        t.results.push(
          item(store, summarizeInput(name, body["input"]), String(out["head"] ?? ""), {
            limit: LIMITS.result,
            tokens: Math.ceil(bytes / 4),
          }),
        )
      } else if (row["kind"] === "turn") {
        const started = numberValue(body["startedAt"])
        const completed = numberValue(body["completedAt"])
        const t = current(iso(started))
        if (started) t.startedAt = iso(started)
        t.touch(completed ? iso(completed) : undefined)
        const context = record(body["contextUsage"])
        const usage = record(context["used"])["usage"]
        t.window = numberValue(record(context["window"])["tokens"]) ?? t.window
        if (usage) {
          const u = record(usage)
          t.call(textValue(payload["itemId"]) ?? at, {
            input: numberValue(u["inputTokens"]) ?? 0,
            cacheRead: numberValue(u["cacheReadInputTokens"]) ?? 0,
            cacheWrite: numberValue(u["cacheCreationInputTokens"]) ?? 0,
            output: numberValue(u["outputTokens"]) ?? 0,
          })
        }
      }
    }
    if (turn) done.push(turn.build(toolResultPart))
    return {
      provider: s.provider,
      nativeId: s.nativeId ?? s.id,
      source: "orca-journal",
      cwd: s.cwd,
      model: s.model,
      title: s.title,
      base: [],
      turns: done,
      spawns: [],
      returns: [],
      parentNativeId: null,
      subtitle: null,
    }
  }

  /** Dispatches and mail in the range, with both ends resolved where Orca knows them. */
  edges(from: Date, to: Date, headersOnly = false): RawEdge[] {
    const db = this.orchestration
    if (!db) return []
    const range = [from.toISOString(), to.toISOString()] as const
    // The coarse text range can use a created_at index. The exact comparison also handles timezone offsets.
    const within = (column: string) => {
      const indexed = headersOnly ? `${column} >= date(?1, '-1 day') and ${column} < date(?2, '+2 days') and ` : ""
      return `${indexed}julianday(${column}) between julianday(?1) and julianday(?2)`
    }
    const out: RawEdge[] = []
    const dispatches = db
      .prepare(
        `select d.id, d.creator_orca_session_id, d.creator_dispatch_id, d.assignee_orca_session_id, d.assignee_handle,
                d.created_at, r.coordinator_orca_session_id, t.task_title, t.display_name${
          headersOnly ? "" : ", t.spec"
        }
         from dispatch_contexts d
         left join runs r on r.id = d.run_id
         left join tasks t on t.id = d.task_id
         where ${within("d.created_at")}`,
      )
      .all(range[0], range[1])
    const mail = db
      .prepare(
        `select id, from_handle, to_handle, type, subject${headersOnly ? "" : ", body"}, created_at from messages
         where type not in ('heartbeat', 'dispatch') and ${within("created_at")}`,
      )
      .all(range[0], range[1])
    const resolve = this.resolver(
      headersOnly
        ? [
          ...dispatches.flatMap((d) => [
            ...(d["creator_dispatch_id"] ? [`dispatch:${d["creator_dispatch_id"]}`] : []),
            ...(d["assignee_handle"] ? [String(d["assignee_handle"])] : []),
          ]),
          ...mail.flatMap((m) => [requiredText(m, "from_handle"), requiredText(m, "to_handle")]),
        ]
        : undefined,
    )
    for (const d of dispatches) {
      const parent = d["creator_dispatch_id"] ? resolve(`dispatch:${d["creator_dispatch_id"]}`) : null
      const assignee = textValue(d["assignee_handle"])
      out.push({
        id: requiredText(d, "id"),
        kind: "dispatch",
        from: textValue(d["creator_orca_session_id"]) ?? parent ?? textValue(d["coordinator_orca_session_id"]) ?? null,
        to: textValue(d["assignee_orca_session_id"]) ?? (assignee ? resolve(assignee) : null),
        at: sqlTime(requiredText(d, "created_at")),
        subject: textValue(d["task_title"] ?? d["display_name"]) ?? "dispatch",
        body: textValue(d["spec"]) ?? "",
      })
    }
    for (const m of mail) {
      out.push({
        id: requiredText(m, "id"),
        kind: MAIL_KINDS.find((kind) => kind === m["type"]) ?? "status",
        from: resolve(requiredText(m, "from_handle")),
        to: resolve(requiredText(m, "to_handle")),
        at: sqlTime(requiredText(m, "created_at")),
        subject: textValue(m["subject"]) ?? "",
        body: textValue(m["body"]) ?? "",
      })
    }
    return out
  }

  /** Map an Orca mail address to a session id ("orca:items" for the items mailbox). */
  resolver(onlyHandles?: string[]): (handle: string) => string | null {
    const db = this.orchestration
    const byDispatch = new Map<string, string>()
    const byHandle = new Map<string, string>()
    const byRun = new Map<string, string>()
    const handles = onlyHandles ? [...new Set(onlyHandles.map((handle) => handle.trim().toLowerCase()))] : undefined
    const dispatchIds = handles?.filter((h) => h.startsWith("dispatch:")).map((h) => h.slice(9))
    const runIds = handles?.filter((h) => h.startsWith("run:")).map((h) => h.slice(4))
    if (db) {
      for (
        const d of db
          .prepare(`select id, assignee_handle, assignee_orca_session_id from dispatch_contexts
            ${
            handles
              ? "where id in (select value from json_each(?1)) or lower(assignee_handle) in (select value from json_each(?2))"
              : ""
          }
            order by created_at`)
          .all(...(handles ? [JSON.stringify(dispatchIds), JSON.stringify(handles)] : []))
      ) {
        const session = textValue(d["assignee_orca_session_id"])
        if (!session) continue
        byDispatch.set(requiredText(d, "id"), session)
        if (d["assignee_handle"]) byHandle.set(String(d["assignee_handle"]).toLowerCase(), session)
      }
      // Orca clears a run's coordinator when its chat is closed; the session that dispatched the run's
      // tasks is still the one its mail was meant for.
      const runs = db.prepare(
        `select r.id, coalesce(r.coordinator_orca_session_id, (
           select d.creator_orca_session_id from dispatch_contexts d
           where d.run_id = r.id and d.creator_orca_session_id is not null
           group by d.creator_orca_session_id order by count(*) desc limit 1)) as coordinator
         from runs r ${runIds ? "where r.id in (select value from json_each(?1))" : ""}`,
      )
      for (const r of runs.all(...(runIds ? [JSON.stringify(runIds)] : []))) {
        const coordinator = textValue(r["coordinator"])
        if (coordinator) byRun.set(requiredText(r, "id"), coordinator)
      }
    }
    return (raw) => {
      const h = raw.trim().toLowerCase()
      if (h === "orca:items") return h
      const [scheme, rest] = h.includes(":") ? [h.slice(0, h.indexOf(":")), h.slice(h.indexOf(":") + 1)] : ["", h]
      if (scheme === "orca_session_id") {
        // Older Claude chats were addressed by their native id: claude_<uuid with underscores>.
        const native = /^claude_([0-9a-f_]{36})$/.exec(rest)?.[1]
        return native ? `native:claude:${native.replaceAll("_", "-")}` : rest
      }
      if (scheme === "dispatch") return byDispatch.get(rest) ?? null
      if (scheme === "run") return byRun.get(rest) ?? null
      return byHandle.get(h) ?? null
    }
  }

  close(): void {
    this.sessions?.close()
    this.orchestration?.close()
  }
}

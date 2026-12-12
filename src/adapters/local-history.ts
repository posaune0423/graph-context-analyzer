import path from "node:path"
import { assembleGraph } from "../application/assemble-graph.ts"
import type {
  HistoryMessage,
  HistorySession,
  ParentLink,
  Period,
  RawSession,
  SessionHistory,
  SessionObservation,
} from "../application/history.ts"
import { accountLabels, canonicalPath } from "../lib/accounts.ts"
import { accountFilter } from "../lib/account-filter.ts"
import type { Account, AccountId, Edge, Graph, Session } from "../lib/contract.ts"
import { Orca, type OrcaSession } from "./orca.ts"
import { BlobStore } from "../lib/parts.ts"
import { botDirectory } from "./bots.ts"
import {
  childMetadata,
  claudeChildren,
  mtime,
  type NativeTranscript,
  rolloutStart,
  titleLookup,
  transcripts,
} from "./native-history.ts"
import { type ParseJob, readTranscripts, transcriptKey } from "./parallel-reader.ts"

export interface LocalSources {
  orcaDir: string
  claudeRoots: string[]
  codexRoots: string[]
  accountLabels?: ReadonlyMap<string, string>
  botsDir: string
  orcaAssets: string | null
}

type SessionHeader = Pick<Session, "id" | "provider" | "nativeId" | "role" | "source" | "startedAt" | "endedAt"> & {
  account: Account
} & Partial<Pick<Session, "title" | "model" | "cwd" | "parentId" | "subtitle" | "avatar">>

function pendingSession(header: SessionHeader): Session {
  return {
    title: header.nativeId ?? header.id,
    subtitle: null,
    avatar: null,
    cwd: null,
    model: null,
    parentId: null,
    ...header,
    ...(header.role === "system" ? {} : { pendingDetails: true }),
    turnsBefore: 0,
    carriedIn: 0,
    base: [],
    turns: [],
  }
}

/** Read-only resources and diagnostics belong to one collection, including concurrent HTTP requests. */
export async function collect(
  o: Period & LocalSources & {
    overview?: boolean
    previewAccounts?: ReadonlySet<AccountId>
    cacheDir?: string
    sessionId?: string
  },
): Promise<Graph> {
  const warnings: string[] = []
  function readOrca<T>(what: string, read: () => T, fallback: T): T {
    try {
      return read()
    } catch (err) {
      warnings.push(`Orca ${what}: ${(err as Error).message}`)
      return fallback
    }
  }
  const db = readOrca("databases", () => new Orca(o.orcaDir), null)
  try {
    if (db && !db.sessions) warnings.push(`no Orca session store in ${o.orcaDir}`)
    const tracked = db ? readOrca("sessions", () => db.listSessions(o.from, o.to), []) : []
    const recordedHomes = new Map<string, Set<string>>()
    for (const { provider, nativeId, accountHome } of tracked) {
      if (!nativeId || !accountHome) continue
      const key = `${provider}:${nativeId}`
      const homes = recordedHomes.get(key) ?? new Set<string>()
      homes.add(canonicalPath(accountHome))
      recordedHomes.set(key, homes)
    }
    const store = new BlobStore()
    const accountFor = accountLabels(o.accountLabels)
    const since = o.from.getTime()
    const options = { recordedHomes, accountFor, warnings }
    const claude = transcripts("claude", { ...options, roots: o.claudeRoots })
    const codex = transcripts("codex", { ...options, roots: o.codexRoots })
    const byProvider = new Map([["claude", claude], ["codex", codex]])
    const target = o.sessionId === undefined ? undefined : tracked.find((s) => s.id === o.sessionId)
    const linked = tracked.filter((s) =>
      o.sessionId === undefined || s === target ||
      (target?.nativeId && s.nativeId === target.nativeId && s.provider === target.provider)
    ).map((session) => ({
      session,
      native: session.nativeId ? byProvider.get(session.provider)?.get(session.nativeId) : undefined,
    }))
    const consumed = new Set(linked.flatMap(({ native }) => native ? [native] : []))
    const external = [...claude, ...codex].flatMap(([nativeId, native]) => {
      if (consumed.has(native) || (o.sessionId !== undefined && o.sessionId !== `${native.provider}:${nativeId}`)) {
        return []
      }
      if (o.sessionId !== undefined && tracked.some((s) => s.nativeId === nativeId && s.provider === native.provider)) {
        return []
      }
      const updatedAt = mtime(native.file)
      return updatedAt >= since ? [{ nativeId, native, updatedAt }] : []
    })
    const childId = (file: string) => path.basename(file, ".jsonl").slice("agent-".length)
    const children = o.sessionId === undefined || o.sessionId.startsWith("claude-sub:")
      ? [...claudeChildren(claude, since)].filter((child) =>
        o.sessionId === undefined || typeof child === "string" || o.sessionId === `claude-sub:${childId(child.file)}`
      )
      : []
    const bots = botDirectory(o.botsDir, o.orcaAssets)
    const trackedAccount = (s: OrcaSession, native?: NativeTranscript): Account => {
      if (native) return native.account
      const homes = recordedHomes.get(`${s.provider}:${s.nativeId}`)
      const home = homes?.values().next().value ?? (s.accountHome ? canonicalPath(s.accountHome) : null)
      return accountFor(s.provider, home, (homes?.size ?? 0) > 1)
    }
    if (o.overview) {
      const nodes = new Map<string, Session>()
      const byId = new Map<string, Session>()
      const edges: Edge[] = []
      const eligible = o.previewAccounts?.size ? accountFilter(o.previewAccounts) : undefined
      const add = (header: SessionHeader) => {
        const key = `${header.provider}:${header.nativeId ?? header.id}`
        if (eligible && !eligible(header)) return
        const existing = nodes.get(key)
        const session = existing ?? pendingSession(header)
        if (!existing) nodes.set(key, session)
        byId.set(header.id, session)
        return session
      }
      for (const { session: s, native } of linked) {
        const account = trackedAccount(s, native)
        if (eligible && !eligible({ provider: s.provider, account })) continue
        const bot = bots.find(s.cwd)
        add({
          id: s.id,
          provider: s.provider,
          nativeId: s.nativeId ?? s.id,
          title: s.title ?? s.nativeId ?? s.id,
          account,
          source: native?.file ?? "orca-journal",
          cwd: s.cwd,
          model: s.model,
          role: bot ? "bot" : "chat",
          subtitle: bot?.name ?? null,
          avatar: bot?.avatar ?? null,
          startedAt: new Date(s.createdAt).toISOString(),
          endedAt: new Date(s.updatedAt).toISOString(),
        })
      }
      const titleFor = titleLookup(o.codexRoots)
      for (const { nativeId, native, updatedAt } of external) {
        const start = native.provider === "codex" ? rolloutStart(native.file, nativeId) : undefined
        if (start !== undefined && start > o.to.getTime()) continue
        const at = new Date(updatedAt).toISOString()
        const entry = titleFor(native, nativeId)
        const fallback = native.provider === "claude" ? path.basename(path.dirname(native.file)) : "Codex"
        add({
          id: `${native.provider}:${nativeId}`,
          provider: native.provider,
          nativeId,
          role: "external",
          title: entry?.title ?? `${fallback} \u00b7 ${nativeId.slice(-8)}`,
          cwd: entry?.cwd ?? null,
          account: native.account,
          source: native.file,
          startedAt: start === undefined ? at : new Date(Math.min(start, updatedAt)).toISOString(),
          endedAt: at,
        })
      }
      for (const child of children) {
        if (typeof child === "string") {
          warnings.push(child)
          continue
        }
        const nativeId = childId(child.file)
        const { description, subtitle, toolUseId } = childMetadata(child.file)
        const at = new Date(child.updatedAt).toISOString()
        const session = add({
          id: `claude-sub:${nativeId}`,
          provider: child.provider,
          nativeId,
          parentId: nodes.get(`claude:${child.parentNativeId}`)?.id ?? null,
          title: description ?? nativeId,
          subtitle,
          role: "subagent",
          account: child.account,
          source: child.file,
          startedAt: at,
          endedAt: at,
        })
        if (
          session?.parentId && session.id === `claude-sub:${nativeId}` && (toolUseId || description || subtitle) &&
          child.updatedAt <= o.to.getTime()
        ) {
          edges.push({
            id: `subagent:${session.parentId}->${session.id}`,
            kind: "subagent",
            from: session.parentId,
            to: session.id,
            at,
            subject: description ?? "subagent",
            blob: null,
            fromTurn: null,
            toTurn: null,
          })
        }
      }
      const endpoint = (id: string | null) =>
        id?.startsWith("native:") ? nodes.get(id.slice(7)) : id ? byId.get(id) : undefined
      const mailbox = (at: string) => {
        const existing = byId.get("orca:items")
        if (!existing) {
          return add({
            id: "orca:items",
            provider: "orca",
            account: { id: "orca:default", label: "orca:default" },
            title: "Orca items",
            subtitle: "item tracker mailbox",
            nativeId: null,
            role: "system",
            source: null,
            startedAt: at,
            endedAt: at,
          })
        }
        if (at < existing.startedAt) existing.startedAt = at
        if (at > existing.endedAt) existing.endedAt = at
        return existing
      }
      for (const message of db ? readOrca("mail", () => db.edges(o.from, o.to, true), []) : []) {
        if (message.from === message.to) continue
        const from = endpoint(message.from)
        const to = endpoint(message.to)
        const sender = to && message.from === "orca:items" ? mailbox(message.at) : from
        const receiver = from && message.to === "orca:items" ? mailbox(message.at) : to
        if (!sender || !receiver || sender === receiver) continue
        if (message.kind === "dispatch") {
          if (receiver.role === "chat") receiver.role = "worker"
          receiver.parentId ??= sender.id
        }
        edges.push({
          id: message.id,
          kind: message.kind,
          from: sender.id,
          to: receiver.id,
          at: message.at,
          subject: message.subject,
          blob: null,
          fromTurn: null,
          toTurn: null,
        })
      }
      return {
        version: 1,
        range: { from: o.from.toISOString(), to: o.to.toISOString() },
        generatedAt: new Date().toISOString(),
        sessions: [...nodes.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
        edges: edges.sort((a, b) => a.at.localeCompare(b.at)),
        blobs: {},
        images: bots.images,
        warnings,
      }
    }
    const jobs = [
      ...consumed,
      ...external.map(({ native }) => native),
      ...children.filter((child) => typeof child !== "string"),
    ]
    const parsed = await readTranscripts(jobs, store, o.cacheDir)
    const read = (job: ParseJob): RawSession | null => {
      const result = parsed.get(transcriptKey(job))
      if (typeof result === "string") {
        warnings.push(result)
        return null
      }
      return result ? { ...result } : null
    }
    const sessions = function* (): Iterable<HistorySession> {
      for (const { session: s, native } of linked) {
        const account = trackedAccount(s, native)
        yield {
          id: s.id,
          provider: s.provider,
          nativeId: s.nativeId,
          read(): SessionObservation | null {
            const raw = native
              ? read(native)
              : db && readOrca(`journal of ${s.id}`, () => db.journalSession(s, store), null)
            if (!raw) return null
            raw.title = s.title ?? raw.title
            raw.model ??= s.model
            raw.cwd = s.cwd ?? raw.cwd
            const bot = bots.find(raw.cwd)
            if (bot) raw.subtitle = bot.name
            return { raw, account, role: bot ? "bot" : "chat", avatar: bot?.avatar ?? null }
          },
        }
      }
      for (const { nativeId, native: transcript } of external) {
        yield {
          id: `${transcript.provider}:${nativeId}`,
          provider: transcript.provider,
          nativeId,
          read(): SessionObservation | null {
            const raw = read(transcript)
            if (!raw) return null
            const parent: ParentLink | undefined = raw.parentNativeId
              ? { kind: "thread", parentNativeId: raw.parentNativeId, finishedAt: raw.finishedAt ?? null }
              : undefined
            return {
              raw,
              account: transcript.account,
              role: parent ? "subagent" : "external",
              ...(parent && { parent }),
            }
          },
        }
      }
      for (const child of children) {
        if (typeof child === "string") {
          warnings.push(child)
          continue
        }
        const raw = read(child)
        if (!raw) continue
        // Claude child rows may carry the parent sessionId; the agent filename identifies the child.
        raw.nativeId = childId(child.file)
        const { subtitle, ...relation } = childMetadata(child.file)
        raw.title = relation.description ?? raw.title
        raw.subtitle = subtitle
        const { account, parentNativeId, provider } = child
        yield {
          id: `${provider}-sub:${raw.nativeId}`,
          provider,
          nativeId: raw.nativeId,
          read: () => ({
            raw,
            account,
            role: "subagent",
            parent: {
              kind: "tool",
              parentNativeId,
              ...relation,
            },
          }),
        }
      }
    }

    const address = db && o.sessionId === undefined ? readOrca("addresses", () => db.resolver(), () => null) : null
    const resolvedHandles = new Map<string, string | null>()
    const identities = new Map<string, string>()
    if (o.sessionId !== undefined) {
      for (const session of tracked) {
        const native = `native:${session.provider}:${session.nativeId ?? session.id}`
        const canonical = identities.get(native) ?? session.id
        identities.set(native, canonical)
        identities.set(session.id, canonical)
      }
    }
    const history: SessionHistory = {
      sessions,
      warnings,
      blobs: store.blobs,
      images: bots.images,
      mailboxes: new Map([["orca:items", {
        provider: "orca",
        account: { id: "orca:default", label: "orca:default" },
        title: "Orca items",
        subtitle: "item tracker mailbox",
      }]]),
      messageSource: "Orca",
      resolveHandle(handle): string | null {
        if (address) return address(handle)
        if (!db) return null
        if (resolvedHandles.has(handle)) return resolvedHandles.get(handle) ?? null
        const id = readOrca("addresses", () => db.resolver([handle])(handle), null)
        let sender = id ? identities.get(id) ?? null : null
        if (!sender && id?.startsWith("native:claude:")) {
          const nativeId = id.slice("native:claude:".length)
          const transcript = claude.get(nativeId)
          if (transcript && mtime(transcript.file) >= since) sender = `claude:${nativeId}`
        }
        if (id === "orca:items") sender = id
        resolvedHandles.set(handle, sender)
        return sender
      },
      *messages(): Iterable<HistoryMessage> {
        if (!db || o.sessionId !== undefined) return
        for (const { body, ...edge } of readOrca("mail", () => db.edges(o.from, o.to), [])) {
          yield { ...edge, blob: store.put(body) }
        }
      },
    }
    return assembleGraph(o, history)
  } finally {
    db?.close()
  }
}

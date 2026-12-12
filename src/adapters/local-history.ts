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
import type { Account, AccountId, Graph } from "../lib/contract.ts"
import { Orca } from "./orca.ts"
import { BlobStore } from "../lib/parts.ts"
import { botDirectory } from "./bots.ts"
import { childMetadata, claudeChildren, fileSize, mtime, transcripts } from "./native-history.ts"
import { type ParseJob, readTranscripts } from "./parallel-reader.ts"
import { readTranscript } from "./transcript-worker.ts"

export interface LocalSources {
  orcaDir: string
  claudeRoots: string[]
  codexRoots: string[]
  accountLabels?: ReadonlyMap<string, string>
  botsDir: string
  orcaAssets: string | null
}

interface CandidateSession extends HistorySession {
  account: Account
  updatedAt: number
  native?: ParseJob | undefined
}

/** Keep the first paint bounded even when a recently touched file has no turn in the period. */
function* previewSessions(
  candidates: Iterable<CandidateSession>,
  period: Period,
  limit: number,
  accounts?: ReadonlySet<AccountId>,
): Iterable<HistorySession> {
  const until = period.to.getTime()
  const from = period.from.toISOString()
  const to = period.to.toISOString()
  // In-range updates first, then sessions continued after the period, nearest first.
  const compare = (a: CandidateSession, b: CandidateSession) => {
    if (a.updatedAt > until && b.updatedAt > until) return a.updatedAt - b.updatedAt
    if (a.updatedAt > until) return 1
    if (b.updatedAt > until) return -1
    return b.updatedAt - a.updatedAt
  }
  const groups = new Map<string, { newest: CandidateSession; sessions: CandidateSession[] }>()
  const eligible = accounts?.size ? accountFilter(accounts) : undefined
  for (const candidate of candidates) {
    if (eligible && !eligible(candidate)) continue
    const key = `${candidate.provider}:${candidate.nativeId ?? candidate.id}`
    const group = groups.get(key)
    if (!group) groups.set(key, { newest: candidate, sessions: [candidate] })
    else {
      if (compare(candidate, group.newest) < 0) group.newest = candidate
      // Aliases backed by one file share their turns. Journals have separate records.
      if (!candidate.native) group.sessions.push(candidate)
    }
  }
  // Rank each native session by its most recent alias, then try aliases in full-graph order.
  const ranked = [...groups.values()].sort((a, b) => compare(a.newest, b.newest))
  let shown = 0
  let attempted = 0
  const seen = new Set<string>()
  for (const { sessions } of ranked) {
    for (const candidate of sessions) {
      if (shown >= limit || attempted >= limit * 4) return
      if (candidate.native) {
        // Large transcripts still participate in the complete graph.
        if (fileSize(candidate.native.file) > 4 * 1024 * 1024) continue
      }
      attempted++
      const observation = candidate.read()
      if (!observation || !observation.raw.turns.some((t) => t.endedAt >= from && t.startedAt <= to)) continue
      const key = `${candidate.provider}:${observation.raw.nativeId}`
      if (seen.has(key)) continue
      seen.add(key)
      shown++
      yield { ...candidate, read: () => observation }
      break
    }
  }
}

/** Read-only resources and diagnostics belong to one collection, including concurrent HTTP requests. */
export async function collect(
  o: Period & LocalSources & { previewLimit?: number; previewAccounts?: ReadonlySet<AccountId> },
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
    const linked = tracked.map((session) => ({
      session,
      native: session.nativeId ? byProvider.get(session.provider)?.get(session.nativeId) : undefined,
    }))
    const consumed = new Set(linked.flatMap(({ native }) => native ? [native] : []))
    const external = [...claude, ...codex].flatMap(([nativeId, native]) => {
      if (consumed.has(native)) return []
      const updatedAt = mtime(native.file)
      return updatedAt >= since ? [{ nativeId, native, updatedAt }] : []
    })
    const children = o.previewLimit === undefined ? [...claudeChildren(claude, since)] : []
    const jobs = [
      ...consumed,
      ...external.map(({ native }) => native),
      ...children.filter((child) => typeof child !== "string"),
    ]
    const parsed = o.previewLimit === undefined ? await readTranscripts(jobs, store) : undefined
    const read = (job: ParseJob): RawSession | null => {
      const result = parsed ? parsed.get(job.file) : readTranscript(job, store)
      if (typeof result === "string") {
        warnings.push(result)
        return null
      }
      return result ? { ...result } : null
    }
    const bots = botDirectory(o.botsDir, o.orcaAssets)

    const sessions = function* (): Iterable<CandidateSession> {
      for (const { session: s, native } of linked) {
        const homes = recordedHomes.get(`${s.provider}:${s.nativeId}`)
        const home = homes?.values().next().value ?? (s.accountHome ? canonicalPath(s.accountHome) : null)
        const account = native?.account ?? accountFor(s.provider, home, (homes?.size ?? 0) > 1)
        yield {
          account,
          updatedAt: s.updatedAt,
          native,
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
      for (const { nativeId, native: transcript, updatedAt } of external) {
        yield {
          updatedAt,
          account: transcript.account,
          native: transcript,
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
        const { subtitle, ...relation } = childMetadata(child.file)
        raw.title = relation.description ?? raw.title
        raw.subtitle = subtitle
        const { account, parentNativeId, provider } = child
        yield {
          updatedAt: 0,
          account,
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

    const history: SessionHistory = {
      sessions: () =>
        o.previewLimit === undefined ? sessions() : previewSessions(sessions(), o, o.previewLimit, o.previewAccounts),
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
      resolveHandle: db && o.previewLimit === undefined
        ? readOrca("addresses", () => db.resolver(), () => null)
        : () => null,
      *messages(): Iterable<HistoryMessage> {
        if (!db || o.previewLimit !== undefined) return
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

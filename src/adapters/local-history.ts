import { assembleGraph } from "../application/assemble-graph.ts"
import type {
  HistoryMessage,
  HistorySession,
  NativeTranscript,
  ParentLink,
  Period,
  SessionHistory,
  SessionObservation,
} from "../application/history.ts"
import { accountLabels, canonicalPath } from "../lib/accounts.ts"
import type { Graph } from "../lib/contract.ts"
import { Orca } from "./orca.ts"
import { BlobStore } from "../lib/parts.ts"
import { botDirectory } from "./bots.ts"
import { claudeHistory, codexHistory } from "./native-history.ts"

export interface LocalSources {
  orcaDir: string
  claudeRoots: string[]
  codexRoots: string[]
  accountLabels?: ReadonlyMap<string, string>
  botsDir: string
  orcaAssets: string | null
}

/** Read-only resources and diagnostics belong to one collection, including concurrent HTTP requests. */
// deno-lint-ignore require-await -- Keep read failures inside the graph loader's promise.
export async function collect(o: Period & LocalSources): Promise<Graph> {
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
    const options = { recordedHomes, accountFor, store, warnings, since }
    const nativeSources = [
      claudeHistory({ ...options, roots: o.claudeRoots }),
      codexHistory({ ...options, roots: o.codexRoots }),
    ]
    const byProvider = new Map(nativeSources.map((s) => [s.provider, s]))
    const bots = botDirectory(o.botsDir, o.orcaAssets)

    const sessions = function* (): Iterable<HistorySession> {
      const consumed = new Set<NativeTranscript>()
      for (const s of tracked) {
        const native = s.nativeId ? byProvider.get(s.provider)?.transcripts.get(s.nativeId) : undefined
        if (native) consumed.add(native)
        yield {
          id: s.id,
          provider: s.provider,
          nativeId: s.nativeId,
          read(): SessionObservation | null {
            const raw = native
              ? native.read()
              : db && readOrca(`journal of ${s.id}`, () => db.journalSession(s, store), null)
            if (!raw) return null
            raw.title = s.title ?? raw.title
            raw.model ??= s.model
            raw.cwd = s.cwd ?? raw.cwd
            const bot = bots.find(raw.cwd)
            if (bot) raw.subtitle = bot.name
            const homes = recordedHomes.get(`${s.provider}:${s.nativeId}`)
            const home = homes?.values().next().value ?? (s.accountHome ? canonicalPath(s.accountHome) : null)
            const account = native?.account ?? accountFor(s.provider, home, (homes?.size ?? 0) > 1)
            return { raw, account, role: bot ? "bot" : "chat", avatar: bot?.avatar ?? null }
          },
        }
      }
      for (const source of nativeSources) {
        for (const [nativeId, transcript] of source.transcripts) {
          if (consumed.has(transcript) || !transcript.modifiedSince(since)) continue
          yield {
            id: `${source.provider}:${nativeId}`,
            provider: source.provider,
            nativeId,
            read(): SessionObservation | null {
              const raw = transcript.read()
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
      }
      for (const source of nativeSources) {
        for (const { raw, account, parentNativeId, toolUseId, description } of source.children()) {
          yield {
            id: `${source.provider}-sub:${raw.nativeId}`,
            provider: source.provider,
            nativeId: raw.nativeId,
            read: () => ({
              raw,
              account,
              role: "subagent",
              parent: {
                kind: "tool",
                parentNativeId,
                ...(toolUseId === undefined ? {} : { toolUseId }),
                ...(description === undefined ? {} : { description }),
              },
            }),
          }
        }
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
      resolveHandle: db ? readOrca("addresses", () => db.resolver(), () => null) : () => null,
      *messages(): Iterable<HistoryMessage> {
        if (!db) return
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

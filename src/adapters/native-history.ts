import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import type { Account } from "../lib/contract.ts"
import { type accountLabels, canonicalPath } from "../lib/accounts.ts"
import { record, records, textValue } from "./transcript.ts"
import { ROLLOUT_ID } from "./codex.ts"
import type { ParseJob } from "./parallel-reader.ts"

interface HistoryOptions {
  roots: string[]
  recordedHomes: ReadonlyMap<string, Set<string>>
  accountFor: ReturnType<typeof accountLabels>
  warnings: string[]
}

type Candidate = { file: string; homes: ReadonlySet<string> }

export function mtime(file: string): number {
  try {
    return statSync(file).mtimeMs
  } catch {
    return 0
  }
}

function list(dir: string, warnings: string[], recursive = false): string[] {
  try {
    return readdirSync(dir, { encoding: "utf8", recursive })
  } catch (err) {
    warnings.push(`${dir}: ${err instanceof Error ? err.message : String(err)}`)
    return []
  }
}

function* claudeFiles(root: string, warnings: string[]): Generator<[string, string]> {
  for (const name of list(root, warnings)) {
    const project = path.join(root, name)
    if (name.endsWith(".jsonl") || !statSync(project, { throwIfNoEntry: false })?.isDirectory()) continue
    for (const f of list(project, warnings)) {
      if (f.endsWith(".jsonl")) yield [f.slice(0, -6), path.join(project, f)]
    }
  }
}

/** Codex v7 thread IDs record an absolute creation time. Confirm it against the rollout's local date. */
export function rolloutStart(file: string, id: string): number | undefined {
  if (id[14] !== "7") return undefined
  const date = /^rollout-(\d{4}-\d{2}-\d{2})T/.exec(path.basename(file))?.[1]
  if (!date) return undefined
  const midnight = Date.parse(`${date}T00:00:00Z`)
  const timestamp = Number.parseInt(id.slice(0, 13).replace("-", ""), 16)
  const hour = 3_600_000
  return timestamp >= midnight - 14 * hour && timestamp < midnight + 36 * hour ? timestamp : undefined
}

function* codexFiles(root: string, warnings: string[]): Generator<[string, string]> {
  for (const rel of list(root, warnings, true)) {
    const id = ROLLOUT_ID.exec(rel)?.[1]
    if (id) yield [id, path.join(root, rel)]
  }
}

export interface NativeTranscript extends ParseJob {
  account: Account
}

export function transcripts(
  provider: "claude" | "codex",
  { roots, recordedHomes, accountFor, warnings }: HistoryOptions,
): Map<string, NativeTranscript> {
  const homesByRoot = new Map<string, Set<string>>()
  for (const dir of roots.filter(existsSync)) {
    const root = canonicalPath(dir)
    const home = /^(projects|sessions|archived_sessions)$/.test(path.basename(dir)) ? path.dirname(dir) : dir
    const homes = homesByRoot.get(root) ?? new Set<string>()
    homes.add(canonicalPath(home))
    homesByRoot.set(root, homes)
  }
  const discover = provider === "claude" ? claudeFiles : codexFiles
  const candidates = new Map<string, Candidate[]>()
  for (const [root, homes] of homesByRoot) {
    for (const [id, file] of discover(root, warnings)) {
      const files = candidates.get(id) ?? []
      files.push({ file, homes })
      candidates.set(id, files)
    }
  }
  const found = new Map<string, NativeTranscript>()
  for (const [id, files] of candidates) {
    const homes = recordedHomes.get(`${provider}:${id}`) ?? new Set(files.flatMap((f) => [...f.homes]))
    const home = homes.size === 1 ? homes.values().next().value ?? null : null
    const matching = home ? files.filter((f) => f.homes.has(home)) : []
    const [first, ...rest] = matching.length ? matching : files
    if (!first) continue
    const { file } = rest.reduce((latest, f) => mtime(f.file) >= mtime(latest.file) ? f : latest, first)
    found.set(id, {
      file,
      account: accountFor(provider, home, homes.size > 1),
      provider,
    })
  }
  return found
}

interface IndexEntry {
  title: string | undefined
  cwd: string | undefined
}

/** Read each optional provider-maintained title index once during an overview. */
export function titleLookup(codexRoots: string[]): (file: NativeTranscript, id: string) => IndexEntry | undefined {
  const roots = codexRoots.map(canonicalPath).sort((a, b) => b.length - a.length)
  const indexes = new Map<string, Map<string, IndexEntry>>()
  return (native, id) => {
    let index: string
    if (native.provider === "claude") index = path.join(path.dirname(native.file), "sessions-index.json")
    else {
      const root = roots.find((r) => native.file.startsWith(r + path.sep))
      if (!root) return undefined
      const home = /^(sessions|archived_sessions)$/.test(path.basename(root)) ? path.dirname(root) : root
      index = path.join(home, "session_index.jsonl")
    }
    let entries = indexes.get(index)
    if (!entries) {
      entries = new Map()
      indexes.set(index, entries)
      try {
        const size = statSync(index, { throwIfNoEntry: false })?.size
        if (!size || size > 8 * 1024 * 1024) return undefined
        const content = readFileSync(index, "utf8")
        if (native.provider === "claude") {
          for (const row of records(record(JSON.parse(content))["entries"])) {
            const key = textValue(row["sessionId"])
            if (key) {
              entries.set(key, {
                title: textValue(row["summary"]) ?? textValue(row["firstPrompt"]),
                cwd: textValue(row["projectPath"]),
              })
            }
          }
        } else {
          for (const line of content.split("\n")) {
            if (!line.trim()) continue
            try {
              const row = record(JSON.parse(line))
              const key = textValue(row["id"])
              if (key) entries.set(key, { title: textValue(row["thread_name"]), cwd: undefined })
            } catch {
              // A malformed or incomplete row has no bearing on the other titles.
            }
          }
        }
      } catch {
        // Older installations may have no index, and a writer may be appending a row.
      }
    }
    return entries.get(id)
  }
}

interface ChildFile extends NativeTranscript {
  updatedAt: number
  parentNativeId: string
}

/** A child can run inside the range even when its parent has no turn there. */
export function* claudeChildren(files: Map<string, NativeTranscript>, since: number): Generator<ChildFile | string> {
  for (const [parentNativeId, parent] of files) {
    const dir = path.join(parent.file.slice(0, -".jsonl".length), "subagents")
    if (!existsSync(dir)) continue
    const warnings: string[] = []
    const names = list(dir, warnings)
    yield* warnings
    for (const name of names) {
      if (!/^agent-.+\.jsonl$/.test(name)) continue
      const file = path.join(dir, name)
      const updatedAt = mtime(file)
      if (updatedAt >= since) yield { file, provider: "claude", parentNativeId, account: parent.account, updatedAt }
    }
  }
}

export function childMetadata(file: string): { description?: string; toolUseId?: string; subtitle: string | null } {
  let meta: Record<string, unknown> = {}
  try {
    meta = record(JSON.parse(readFileSync(file.replace(/\.jsonl$/, ".meta.json"), "utf8")))
  } catch {
    /* older Claude Code wrote no meta file */
  }
  const description = textValue(meta["description"])
  const toolUseId = textValue(meta["toolUseId"])
  return {
    ...(description === undefined ? {} : { description }),
    ...(toolUseId === undefined ? {} : { toolUseId }),
    subtitle: textValue(meta["agentType"]) ?? null,
  }
}

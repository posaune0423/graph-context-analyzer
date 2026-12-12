import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import type { ChildTranscript, NativeHistory, NativeTranscript, RawSession } from "../application/history.ts"
import { type accountLabels, canonicalPath } from "../lib/accounts.ts"
import { parseClaude } from "./claude.ts"
import { record, textValue } from "./transcript.ts"
import { parseCodex, ROLLOUT_ID } from "./codex.ts"
import type { BlobStore } from "../lib/parts.ts"

interface HistoryOptions {
  roots: string[]
  recordedHomes: ReadonlyMap<string, Set<string>>
  accountFor: ReturnType<typeof accountLabels>
  store: BlobStore
  warnings: string[]
  since: number
}

type Candidate = { file: string; homes: ReadonlySet<string> }

function mtime(file: string): number {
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

function read(file: string, parse: typeof parseClaude, store: BlobStore, warnings: string[]): RawSession | null {
  try {
    return parse(file, readFileSync(file, "utf8"), store)
  } catch (err) {
    warnings.push(`${file}: ${err instanceof Error ? err.message : String(err)}`)
    return null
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

function* codexFiles(root: string, warnings: string[]): Generator<[string, string]> {
  for (const rel of list(root, warnings, true)) {
    const id = ROLLOUT_ID.exec(rel)?.[1]
    if (id) yield [id, path.join(root, rel)]
  }
}

function transcripts(
  provider: "claude" | "codex",
  discover: typeof claudeFiles,
  parse: typeof parseClaude,
  { roots, recordedHomes, accountFor, store, warnings }: HistoryOptions,
): Map<string, NativeTranscript & { file: string }> {
  const homesByRoot = new Map<string, Set<string>>()
  for (const dir of roots.filter(existsSync)) {
    const root = canonicalPath(dir)
    const home = /^(projects|sessions|archived_sessions)$/.test(path.basename(dir)) ? path.dirname(dir) : dir
    const homes = homesByRoot.get(root) ?? new Set<string>()
    homes.add(canonicalPath(home))
    homesByRoot.set(root, homes)
  }
  const candidates = new Map<string, Candidate[]>()
  for (const [root, homes] of homesByRoot) {
    for (const [id, file] of discover(root, warnings)) {
      const files = candidates.get(id) ?? []
      files.push({ file, homes })
      candidates.set(id, files)
    }
  }
  const found = new Map<string, NativeTranscript & { file: string }>()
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
      modifiedSince: (since: number) => mtime(file) >= since,
      read: () => read(file, parse, store, warnings),
    })
  }
  return found
}

export function claudeHistory(options: HistoryOptions): NativeHistory {
  const { store, warnings, since } = options
  const files = transcripts("claude", claudeFiles, parseClaude, options)
  return {
    provider: "claude",
    transcripts: files,
    *children(): Iterable<ChildTranscript> {
      // A child can run inside the range even when its parent has no turn there.
      for (const [parentNativeId, parent] of files) {
        const dir = path.join(parent.file.slice(0, -".jsonl".length), "subagents")
        if (!existsSync(dir)) continue
        for (const name of list(dir, warnings)) {
          if (!/^agent-.+\.jsonl$/.test(name)) continue
          const file = path.join(dir, name)
          if (mtime(file) < since) continue
          const raw = read(file, parseClaude, store, warnings)
          if (!raw) continue
          let meta: Record<string, unknown> = {}
          try {
            meta = record(JSON.parse(readFileSync(file.replace(/\.jsonl$/, ".meta.json"), "utf8")))
          } catch {
            /* older Claude Code wrote no meta file */
          }
          const description = textValue(meta["description"])
          const toolUseId = textValue(meta["toolUseId"])
          raw.title = description ?? raw.title
          raw.subtitle = textValue(meta["agentType"]) ?? null
          yield {
            parentNativeId,
            ...(toolUseId === undefined ? {} : { toolUseId }),
            ...(description === undefined ? {} : { description }),
            account: parent.account,
            raw,
          }
        }
      }
    },
  }
}

export function codexHistory(options: HistoryOptions): NativeHistory {
  return {
    provider: "codex",
    transcripts: transcripts("codex", codexFiles, parseCodex, options),
    children: () => [],
  }
}

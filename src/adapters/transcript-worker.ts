import { readFileSync } from "node:fs"
import { parentPort, workerData } from "node:worker_threads"
import type { RawSession } from "../application/history.ts"
import { BlobStore } from "../lib/parts.ts"
import { parseClaude } from "./claude.ts"
import { parseCodex } from "./codex.ts"

import { openTranscriptCache } from "./transcript-cache.ts"

export type ParseJob = { file: string; provider: "claude" | "codex" }
export interface ParseReply {
  file: string
  result: RawSession | string
  blobs: Record<string, string>
}

// The same module has a .ts URL on JSR and a .js URL in the packed npm CLI.
export const workerModule = import.meta.url

export function readTranscript({ file, provider }: ParseJob, store: BlobStore): RawSession | string {
  try {
    const parse = provider === "claude" ? parseClaude : parseCodex
    return parse(file, readFileSync(file, "utf8"), store)
  } catch (err) {
    return `${file}: ${err instanceof Error ? err.message : String(err)}`
  }
}

export function parseJob(job: ParseJob): ParseReply {
  const store = new BlobStore()
  return { file: job.file, result: readTranscript(job, store), blobs: store.blobs }
}

export function start(): void {
  const port = parentPort
  if (!port) throw new Error("Transcript worker needs a parent port")
  const sent = new Set<string>()
  const cache = openTranscriptCache(typeof workerData === "string" ? workerData : undefined)
  port.on("message", (job: ParseJob | null) => {
    if (job === null) {
      cache?.close()
      port.postMessage(null)
      return
    }
    const reply = cache ? cache.read(job, () => parseJob(job)) : parseJob(job)
    for (const key of Object.keys(reply.blobs)) {
      if (sent.has(key)) delete reply.blobs[key]
      else sent.add(key)
    }
    port.postMessage({ ...reply, provider: job.provider })
  })
}

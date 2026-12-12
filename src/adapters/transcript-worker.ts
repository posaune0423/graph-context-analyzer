import { readFileSync } from "node:fs"
import { parentPort } from "node:worker_threads"
import type { RawSession } from "../application/history.ts"
import { BlobStore } from "../lib/parts.ts"
import { parseClaude } from "./claude.ts"
import { parseCodex } from "./codex.ts"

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

export function start(): void {
  const port = parentPort
  if (!port) throw new Error("Transcript worker needs a parent port")
  const sent = new Set<string>()
  port.on("message", (job: ParseJob) => {
    const store = new BlobStore()
    const result = readTranscript(job, store)
    for (const key of Object.keys(store.blobs)) {
      if (sent.has(key)) delete store.blobs[key]
      else sent.add(key)
    }
    port.postMessage({ file: job.file, result, blobs: store.blobs } satisfies ParseReply)
  })
}

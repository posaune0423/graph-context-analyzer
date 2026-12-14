import { availableParallelism, totalmem } from "node:os"
import { constrainedMemory } from "node:process"
import { Worker } from "node:worker_threads"
import type { RawSession } from "../application/history.ts"
import type { BlobStore } from "../lib/parts.ts"
import { type ParseJob, parseJob, type ParseReply, readTranscript, workerModule } from "./transcript-worker.ts"

import { openTranscriptCache } from "./transcript-cache.ts"

export type { ParseJob } from "./transcript-worker.ts"

export function transcriptKey(job: ParseJob): string {
  return `${job.provider}:${job.file}`
}

export async function readTranscripts(
  jobs: readonly ParseJob[],
  store: BlobStore,
  cacheDir?: string,
): Promise<Map<string, RawSession | string>> {
  const results = new Map<string, RawSession | string>()
  // Each worker may hold a large rollout. Scale down on small machines and inside memory-limited containers.
  const memory = Math.min(totalmem(), constrainedMemory() || Infinity)
  const memoryLimit = Math.max(1, Math.floor(memory / (2 * 1024 ** 3)))
  const cpus = availableParallelism()
  const concurrency = Math.min(8, cpus, memoryLimit, jobs.length)
  if (jobs.length < 4 || cpus < 2) {
    const cache = jobs.length ? openTranscriptCache(cacheDir) : undefined
    try {
      for (const job of jobs) {
        if (cache) {
          const reply = cache.read(job, () => parseJob(job))
          Object.assign(store.blobs, reply.blobs)
          results.set(transcriptKey(job), reply.result)
        } else results.set(transcriptKey(job), readTranscript(job, store))
      }
    } finally {
      cache?.close()
    }
    return results
  }

  // worker_threads accepts data and file URLs. JSR modules can also have HTTPS URLs.
  const entry = new URL(
    "data:text/javascript," + encodeURIComponent(`import { start } from ${JSON.stringify(workerModule)}; start()`),
  )
  // Set up SQLite's journal before multiple workers open a new database at once.
  const cache = openTranscriptCache(cacheDir)
  cache?.close()
  const pending = jobs.values()
  const workers: Worker[] = []
  function runWorker(): Promise<void> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(entry, { workerData: cache ? cacheDir : undefined })
      workers.push(worker)
      function dispatch(): void {
        const next = pending.next()
        worker.postMessage(next.done ? null : next.value)
      }
      worker.on("error", reject)
      worker.on("messageerror", reject)
      worker.on("exit", (code) => reject(new Error(`Transcript worker exited with code ${code}`)))
      worker.on("message", (reply: (ParseReply & ParseJob) | null) => {
        if (!reply) return resolve()
        Object.assign(store.blobs, reply.blobs)
        results.set(transcriptKey(reply), reply.result)
        dispatch()
      })
      dispatch()
    })
  }
  try {
    await Promise.all(Array.from({ length: concurrency }, runWorker))
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()))
  }
  return results
}

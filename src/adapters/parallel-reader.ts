import { availableParallelism } from "node:os"
import { Worker } from "node:worker_threads"
import type { RawSession } from "../application/history.ts"
import type { BlobStore } from "../lib/parts.ts"
import { type ParseJob, type ParseReply, readTranscript, workerModule } from "./transcript-worker.ts"

export type { ParseJob } from "./transcript-worker.ts"

export async function readTranscripts(
  jobs: readonly ParseJob[],
  store: BlobStore,
): Promise<Map<string, RawSession | string>> {
  const results = new Map<string, RawSession | string>()
  const concurrency = Math.min(4, availableParallelism(), jobs.length)
  if (jobs.length < 4 || concurrency < 2) {
    for (const job of jobs) results.set(job.file, readTranscript(job, store))
    return results
  }

  // worker_threads accepts data and file URLs. JSR modules can also have HTTPS URLs.
  const entry = new URL(
    "data:text/javascript," + encodeURIComponent(`import { start } from ${JSON.stringify(workerModule)}; start()`),
  )
  const pending = jobs.values()
  const workers: Worker[] = []
  function runWorker(): Promise<void> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(entry)
      workers.push(worker)
      function dispatch(): void {
        const next = pending.next()
        if (next.done) resolve()
        else worker.postMessage(next.value)
      }
      worker.on("error", reject)
      worker.on("messageerror", reject)
      worker.on("exit", (code) => reject(new Error(`Transcript worker exited with code ${code}`)))
      worker.on("message", ({ file, result, blobs }: ParseReply) => {
        Object.assign(store.blobs, blobs)
        results.set(file, result)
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

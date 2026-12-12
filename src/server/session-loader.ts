import { parentPort, Worker, workerData } from "node:worker_threads"
import { collect, type LocalSources } from "../adapters/local-history.ts"
import type { Period } from "../application/history.ts"
import type { Graph } from "../lib/contract.ts"

export async function runSessionWorker(): Promise<void> {
  if (!parentPort) throw new Error("Session worker needs a parent port")
  parentPort.postMessage(await collect(workerData))
}

async function readSession(
  options: Period & LocalSources & { sessionId: string; cacheDir: string },
  signal: AbortSignal,
): Promise<Graph> {
  signal.throwIfAborted()
  const entry = new URL(
    "data:text/javascript," + encodeURIComponent(
      `import {runSessionWorker} from ${JSON.stringify(import.meta.url)}; await runSessionWorker()`,
    ),
  )
  const worker = new Worker(entry, { workerData: options })
  const result = Promise.withResolvers<Graph>()
  const abort = () => result.reject(signal.reason)
  signal.addEventListener("abort", abort, { once: true })
  try {
    worker.once("message", result.resolve)
    worker.once("error", result.reject)
    worker.once("messageerror", result.reject)
    worker.once("exit", (code) => result.reject(new Error(`Session worker exited with code ${code}`)))
    return await result.promise
  } finally {
    signal.removeEventListener("abort", abort)
    await worker.terminate()
  }
}

/** One active detail read per server. A disconnected client gives up its place immediately. */
export function createSessionLoader(roots: LocalSources, cacheDir: string): (
  period: Period,
  id: string,
  signal: AbortSignal,
) => Promise<Graph> {
  let busy = false
  const waiting = new Set<() => void>()
  return async (period, sessionId, signal) => {
    signal.throwIfAborted()
    if (busy) {
      const turn = Promise.withResolvers<void>()
      const abort = () => {
        waiting.delete(turn.resolve)
        turn.reject(signal.reason)
      }
      waiting.add(turn.resolve)
      signal.addEventListener("abort", abort, { once: true })
      try {
        await turn.promise
      } finally {
        signal.removeEventListener("abort", abort)
      }
    }
    busy = true
    try {
      return await readSession({ ...roots, ...period, sessionId, cacheDir }, signal)
    } finally {
      const next = waiting.values().next()
      if (next.done) busy = false
      else {
        waiting.delete(next.value)
        next.value()
      }
    }
  }
}

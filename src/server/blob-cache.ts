import type { Graph } from "../lib/contract.ts"

import type { GraphLoader, Period } from "../application/history.ts"

/** Retain content-addressed text across pages, protecting the most recent graph even when it exceeds capacity. */
export function createBlobCache(load: GraphLoader, capacity = 400_000_000): {
  get: (key: string) => string | undefined
  keep: (graph: Graph) => Graph
  refill: (key: string, period: Period) => Promise<string | undefined>
} {
  const blobs = new Map<string, string>()
  let blobChars = 0

  function keep(graph: Graph): Graph {
    for (const [key, text] of Object.entries(graph.blobs)) {
      if (blobs.has(key)) {
        blobs.delete(key) // re-insert as newest
      } else blobChars += text.length
      blobs.set(key, text)
    }
    // Oldest first, but never the text of the graph being sent: its page will ask for it.
    for (const [key, text] of blobs) {
      if (blobChars <= capacity) break
      if (key in graph.blobs) continue
      blobs.delete(key)
      blobChars -= text.length
    }
    return { ...graph, blobs: {} }
  }

  // A page opening several evicted blobs recollects its period only once.
  const refills = new Map<string, Promise<Graph["blobs"]>>()

  async function refill(key: string, period: Period): Promise<string | undefined> {
    const id = `${period.from.toISOString()}/${period.to.toISOString()}`
    let pending = refills.get(id)
    if (!pending) {
      pending = load(period).then((graph) => {
        keep(graph)
        return graph.blobs
      }).finally(() => refills.delete(id))
      refills.set(id, pending)
    }
    const texts = await pending
    return Object.hasOwn(texts, key) ? texts[key] : undefined
  }

  return { get: (key: string) => blobs.get(key), keep, refill }
}

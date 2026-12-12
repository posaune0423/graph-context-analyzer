import { byAccount } from "../lib/account-filter.ts"
import type { AccountId, Graph } from "../lib/contract.ts"

/** Filter an export, including the text and pictures reachable from the selected sessions. */
export function accountExport(graph: Graph, accounts: ReadonlySet<AccountId>): Graph {
  return accounts.size ? trimContent(byAccount(graph, accounts)) : graph
}

export function trimContent(graph: Graph): Graph {
  const parts = graph.sessions.flatMap((s) => [...s.base, ...s.turns.flatMap((t) => t.added)])
  const keys = [
    ...parts.flatMap((p) => [p.blob, ...(p.items ?? []).map((i) => i.blob)]),
    ...graph.edges.map((e) => e.blob),
  ]
  const avatars = new Set(graph.sessions.map((s) => s.avatar))
  return {
    ...graph,
    blobs: referencedBlobs(graph.blobs, keys),
    images: Object.fromEntries(Object.entries(graph.images).filter(([key]) => avatars.has(key))),
  }
}

/** Drop blobs nothing in the graph points at, such as text from turns outside the range. */
function referencedBlobs(all: Record<string, string>, keys: Iterable<string | null>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of keys) if (k && all[k] !== undefined) out[k] = all[k]
  return out
}

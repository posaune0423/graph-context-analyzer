import type { Graph } from "../lib/contract.ts"

type RequestData = (url: string, options?: RequestInit) => Promise<Response>

interface BoardDataOptions {
  request?: RequestData
  maxBlobs?: number
  prefetchConcurrency?: number
  initialBlobRange?: Graph["range"]
}

function parseGraph(raw: Partial<Graph> | null): Graph {
  const now = new Date().toISOString()
  return {
    version: 1,
    range: raw?.range ?? { from: now, to: now },
    generatedAt: raw?.generatedAt ?? "",
    sessions: raw?.sessions ?? [],
    edges: raw?.edges ?? [],
    blobs: raw?.blobs ?? {},
    images: raw?.images ?? {},
    warnings: raw?.warnings ?? [],
  }
}

const query = (range: Graph["range"]) => `from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`

/** One board's embedded graph and optional live transport. Range graphs are always collected fresh. */
export class BoardData {
  graph: Graph
  private readonly request: RequestData | undefined
  private readonly maxBlobs: number
  private readonly prefetchConcurrency: number
  private blobRange: Graph["range"] | null
  private active = 0
  private readonly text = new Map<string, string>()
  private pending = new Map<string, Promise<string | null>>()
  private queue: string[] = []

  constructor(
    embedded: string,
    { request, maxBlobs = 128, prefetchConcurrency = 4, initialBlobRange }: BoardDataOptions = {},
  ) {
    this.graph = parseGraph(JSON.parse(embedded || "{}"))
    this.request = request
    this.maxBlobs = maxBlobs
    this.prefetchConcurrency = prefetchConcurrency
    this.blobRange = initialBlobRange ?? null
  }

  async loadRange(range: Graph["range"], signal: AbortSignal): Promise<Graph> {
    if (!this.request) throw new Error("embedded boards cannot collect another range")
    try {
      const res = await this.request(`graph.json?${query(range)}&blobs=0&account=`, { signal })
      const body: (Partial<Graph> & { error?: string }) | null = await res.json().catch(() => null)
      signal.throwIfAborted()
      if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`)
      if (!Array.isArray(body?.sessions)) throw new Error("the server sent no graph")
      this.queue = []
      this.pending = new Map()
      this.graph = parseGraph(body)
      return this.graph
    } finally {
      this.blobRange = null
    }
  }

  async loadSession(id: string, range: Graph["range"], signal: AbortSignal): Promise<Graph> {
    if (!this.request) throw new Error("embedded boards cannot load session details")
    const params = new URLSearchParams({ id, from: range.from, to: range.to })
    const res = await this.request(`session.json?${params}`, { signal })
    const body: (Partial<Graph> & { error?: string }) | null = await res.json().catch(() => null)
    signal.throwIfAborted()
    if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`)
    if (!Array.isArray(body?.sessions)) throw new Error("the server sent no session details")
    return parseGraph(body)
  }

  blob(key: string | null): string | null | Promise<string | null> {
    if (key === null) return null
    const embedded = Object.hasOwn(this.graph.blobs, key) ? this.graph.blobs[key] : undefined
    if (embedded !== undefined) return embedded
    const request = this.request
    if (!request) return null
    const known = this.text.get(key)
    if (known !== undefined) {
      this.text.delete(key)
      this.text.set(key, known)
      return known
    }
    const pending = this.pending
    const existing = pending.get(key)
    if (existing) return existing
    const displayed = this.graph.range
    const first = this.blobRange ?? displayed
    const url = `blob/${encodeURIComponent(key)}?`
    const req = request(url + query(first))
      .then(async (res) => {
        if (
          res.status === 404 && pending === this.pending && (first.from !== displayed.from || first.to !== displayed.to)
        ) {
          res = await request(url + query(displayed))
        }
        if (res.status === 404) return null
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const text = await res.text()
        if (pending === this.pending && this.maxBlobs > 0) {
          this.text.set(key, text)
          if (this.text.size > this.maxBlobs) {
            const oldest = this.text.keys().next()
            if (!oldest.done) this.text.delete(oldest.value)
          }
        }
        return text
      }).finally(() => {
        this.active--
        pending.delete(key)
        this.pump()
      })
    this.active++
    pending.set(key, req)
    return req
  }

  /** Only the latest hover/selection is queued. Opening a body directly skips the queue. */
  prefetch(keys: string[]): void {
    this.queue = [...new Set(keys)].filter((key) =>
      !Object.hasOwn(this.graph.blobs, key) && !this.text.has(key) && !this.pending.has(key)
    )
    this.pump()
  }

  private pump(): void {
    while (this.active < this.prefetchConcurrency && this.queue.length) {
      const key = this.queue.shift()
      if (key !== undefined) Promise.resolve(this.blob(key)).catch(() => {})
    }
  }
}

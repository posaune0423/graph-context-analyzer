import { assertEquals, assertExists, assertRejects } from "@std/assert"
import { BoardData } from "../src/board/data.ts"

const range = { from: "2026-01-01T00:00:00Z", to: "2026-01-02T00:00:00Z" }

Deno.test("embedded graphs supply defaults and resolve blobs synchronously", () => {
  const data = new BoardData(JSON.stringify({ range, blobs: { b: "synthetic" } }))
  assertEquals(data.graph.edges, [])
  assertEquals(data.blob("b"), "synthetic")
  assertEquals(data.blob("missing"), null)
})

Deno.test("live graphs reload the requested range and keep the last graph on failure", async () => {
  const urls: string[] = []
  const data = new BoardData("{}", {
    request: (url) => {
      urls.push(url)
      return Promise.resolve(
        Response.json(urls.length === 2 ? {} : { sessions: [], range, generatedAt: String(urls.length) }),
      )
    },
  })
  const signal = new AbortController().signal
  await data.loadRange(range, signal)
  assertEquals(data.graph.generatedAt, "1")
  await assertRejects(() => data.loadRange(range, signal), Error, "no graph")
  assertEquals(data.graph.generatedAt, "1")
  await data.loadRange(range, signal)
  assertEquals(data.graph.generatedAt, "3")
  const [first] = urls
  assertExists(first)
  const q = new URL(first, "http://localhost/").searchParams
  assertEquals(Object.fromEntries(q), { ...range, blobs: "0", account: "" })
})

Deno.test("pending session details use the requested range without replacing the board graph", async () => {
  const urls: string[] = []
  const data = new BoardData(JSON.stringify({ range, sessions: [{ id: "preview" }] }), {
    request: (url) => {
      urls.push(url)
      return Promise.resolve(Response.json({ sessions: [], range }))
    },
  })
  const shown = data.graph
  const id = "claude:/tmp/a?b&c"
  const details = await data.loadSession(id, range, new AbortController().signal)
  assertEquals(details.sessions, [])
  assertEquals(data.graph, shown)
  const [url] = urls
  assertExists(url)
  const parsed = new URL(url, "http://localhost/")
  assertEquals(parsed.pathname, "/session.json")
  assertEquals(Object.fromEntries(parsed.searchParams), { id, ...range })
})

Deno.test("warm board blob reads use the refresh range until refresh succeeds", async () => {
  const nextRange = { ...range, to: "2026-01-03T00:00:00Z" }
  const pending = Promise.withResolvers<Response>()
  const urls: string[] = []
  const data = new BoardData(JSON.stringify({ range }), {
    initialBlobRange: nextRange,
    request: (url) => {
      urls.push(url)
      return url.startsWith("graph.json") ? pending.promise : Promise.resolve(new Response("synthetic blob"))
    },
  })
  const refreshing = data.loadRange(nextRange, new AbortController().signal)
  assertEquals(await data.blob("warm"), "synthetic blob")
  const blobUrl = urls.find((url) => url.startsWith("blob/"))
  assertExists(blobUrl)
  assertEquals(Object.fromEntries(new URL(blobUrl, "http://localhost/").searchParams), nextRange)
  pending.resolve(Response.json({ sessions: [], range: nextRange }))
  await refreshing
  assertEquals(await data.blob("after"), "synthetic blob")
  const refreshedBlobUrl = urls.find((url) => url.startsWith("blob/after"))
  assertExists(refreshedBlobUrl)
  assertEquals(Object.fromEntries(new URL(refreshedBlobUrl, "http://localhost/").searchParams), nextRange)
})

Deno.test("a saved board reads a missing blob from its original range when the refresh fails", async () => {
  const rolling = { ...range, from: "2026-01-01T00:10:00Z" }
  const miss = Promise.withResolvers<Response>()
  const data = new BoardData(JSON.stringify({ range }), {
    initialBlobRange: rolling,
    request: (url) => {
      if (url.startsWith("graph.json")) return Promise.resolve(Response.json({}, { status: 503 }))
      const from = new URL(url, "http://localhost").searchParams.get("from")
      return from === range.from ? Promise.resolve(new Response("earlier turn")) : miss.promise
    },
  })
  const text = data.blob("earlier")
  await assertRejects(() => data.loadRange(rolling, new AbortController().signal), Error, "503")
  miss.resolve(new Response(null, { status: 404 }))
  assertEquals(await text, "earlier turn")
})

Deno.test("prefetch and open share a request, cache by recency, and retry misses and failures", async () => {
  const urls: string[] = []
  const statuses = [200, 200, 200, 404, 500, 200]
  const data = new BoardData(JSON.stringify({ range }), {
    maxBlobs: 2,
    request: (url) => {
      urls.push(url)
      const status = statuses.shift()
      assertExists(status, "unexpected blob request")
      return Promise.resolve(new Response(url, { status }))
    },
  })
  data.prefetch(["a"])
  await data.blob("a")
  await data.blob("b")
  await data.blob("a")
  await data.blob("c")
  assertEquals(await data.blob("b"), null)
  await assertRejects(async () => await data.blob("b"), Error, "500")
  await data.blob("b")
  assertEquals(urls.map((u) => u.split("?")[0]), ["blob/a", "blob/b", "blob/c", "blob/b", "blob/b", "blob/b"])
  const [first] = urls
  assertExists(first)
  assertEquals(Object.fromEntries(new URL(first, "http://localhost/").searchParams), range)
})

Deno.test("a superseded range response cannot replace the displayed graph", async () => {
  const pending = Promise.withResolvers<Response>()
  const ctrl = new AbortController()
  const data = new BoardData("{}", {
    request: (_url, options) =>
      options?.signal === ctrl.signal
        ? pending.promise
        : Promise.resolve(Response.json({ sessions: [], generatedAt: "latest" })),
  })
  const old = data.loadRange(range, ctrl.signal)
  ctrl.abort()
  await data.loadRange(range, new AbortController().signal)
  pending.resolve(Response.json({ sessions: [], generatedAt: "stale" }))
  await assertRejects(() => old, DOMException)
  assertEquals(data.graph.generatedAt, "latest")
})

Deno.test("changing ranges drops queued prefetches and retries an in-flight blob in the new range", async () => {
  const nextRange = { ...range, to: "2026-02-02T00:00:00Z" }
  const previous = Promise.withResolvers<Response>()
  const seen: string[] = []
  const data = new BoardData(JSON.stringify({ range }), {
    request: (url) => {
      if (url.startsWith("graph.json")) return Promise.resolve(Response.json({ sessions: [], range: nextRange }))
      const { pathname, searchParams } = new URL(url, "http://localhost/")
      seen.push(pathname)
      if (searchParams.get("to") === nextRange.to) return Promise.resolve(new Response("captured"))
      return previous.promise.then((res) => res.clone())
    },
  })
  data.prefetch(["a", "b", "c", "d", "queued"])
  const old = data.blob("a")
  await data.loadRange(nextRange, new AbortController().signal)
  assertEquals(await data.blob("a"), "captured")
  previous.resolve(new Response(null, { status: 404 }))
  assertEquals(await old, null)
  assertEquals(data.blob("a"), "captured")
  assertEquals(seen, ["/blob/a", "/blob/b", "/blob/c", "/blob/d", "/blob/a"])
})

Deno.test("a new period respects the prefetch budget while an earlier request drains", async () => {
  const old = Promise.withResolvers<Response>()
  const started: string[] = []
  const data = new BoardData(JSON.stringify({ range }), {
    prefetchConcurrency: 1,
    request: (url) => {
      if (url.startsWith("graph.json")) return Promise.resolve(Response.json({ sessions: [], range }))
      const [path = url] = url.split("?")
      started.push(path)
      return path === "blob/old" ? old.promise : Promise.resolve(new Response("new text"))
    },
  })
  data.prefetch(["old"])
  const draining = data.blob("old")
  await data.loadRange(range, new AbortController().signal)
  data.prefetch(["new"])
  assertEquals(started, ["blob/old"])
  old.resolve(new Response("old text"))
  await draining
  assertEquals(started, ["blob/old", "blob/new"])
  assertEquals(await data.blob("new"), "new text")
})

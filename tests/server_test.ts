import { assertEquals } from "@std/assert"
import type { Graph } from "../src/lib/contract.ts"
import { createBoardHandler } from "../src/server/handler.ts"

const from = new Date("2026-01-01T00:00:00Z")
const to = new Date("2026-01-02T00:00:00Z")
const period = { from, to }
const url = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() })

function graph(blobs: Graph["blobs"]): Graph {
  return {
    version: 1,
    range: { from: from.toISOString(), to: to.toISOString() },
    generatedAt: to.toISOString(),
    sessions: [],
    edges: [],
    blobs,
    images: {},
    warnings: [],
  }
}

function request(path: string, host = "localhost:4823"): Request {
  return new Request(`http://127.0.0.1:4823${path}`, { headers: { host } })
}

Deno.test("concurrent blob requests refill an evicted period once", async () => {
  const first = graph({ a: "one", b: "two" })
  const next = graph({ c: "three" })
  const pending = Promise.withResolvers<Graph>()
  const loads: string[] = []
  const handle = createBoardHandler({
    port: () => 4823,
    defaultPeriod: () => period,
    accounts: new Set(),
    blobCapacity: 1,
    load: (requested) => {
      loads.push(requested.from.toISOString())
      if (requested.from.getTime() !== from.getTime()) return Promise.resolve(next)
      return loads.length === 1 ? Promise.resolve(first) : pending.promise
    },
  })
  const response = await handle(request("/graph.json?blobs=0"))
  assertEquals((await response.json()).blobs, {})
  assertEquals(await (await handle(request("/blob/a"))).text(), "one")
  await handle(request("/graph.json?blobs=0&from=2026-01-02T00:00:00Z&to=2026-01-03T00:00:00Z"))
  assertEquals((await handle(request("/blob/a"))).status, 404)
  const a = handle(request(`/blob/a?${url}`))
  const b = handle(request(`/blob/b?${url}`))
  assertEquals(loads, [from.toISOString(), to.toISOString(), from.toISOString()])
  pending.resolve(first)
  assertEquals(await (await a).text(), "one")
  assertEquals(await (await b).text(), "two")
})

Deno.test("host validation follows the bound port, including the default HTTP port", async () => {
  let port = 31821
  const handle = createBoardHandler({
    port: () => port,
    defaultPeriod: () => period,
    accounts: new Set(),
    load: () => Promise.resolve(graph({})),
  })
  assertEquals((await handle(request("/graph.json", "localhost:31821"))).status, 200)
  assertEquals((await handle(request("/graph.json", "localhost:4823"))).status, 403)
  assertEquals((await handle(request("/graph.json", "untrusted.example:31821"))).status, 403)
  port = 80
  assertEquals((await handle(request("/graph.json", "127.0.0.1"))).status, 200)
  assertEquals((await handle(request("/graph.json", "[::1]:80"))).status, 200)
})

Deno.test("disconnecting the session request cancels its detail read", async () => {
  const controller = new AbortController()
  const started = Promise.withResolvers<void>()
  const handle = createBoardHandler({
    port: () => 4823,
    defaultPeriod: () => period,
    accounts: new Set(),
    load: () => Promise.resolve(graph({})),
    session: (_period, _id, signal) => {
      started.resolve()
      return new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true })
      )
    },
  })
  const result = handle(new Request(request("/session.json?id=selected"), { signal: controller.signal }))
  await started.promise
  controller.abort()
  assertEquals((await result).status, 499)
})

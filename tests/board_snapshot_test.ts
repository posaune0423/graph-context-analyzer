import { assert, assertEquals } from "@std/assert"
import { test } from "@std/testing/bdd"
import { chmod, mkdtemp, readdir, readFile, rm, stat, truncate, utimes, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { Graph } from "../src/lib/contract.ts"
import { createBoardSnapshot } from "../src/server/board-snapshot.ts"

test("a private snapshot serves exactly one scope and range, and recent rolling requests", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "gta-board-snapshot-"))
  const dir = path.join(root, "cache")
  try {
    const to = new Date()
    const from = new Date(+to - 86_400_000)
    const period = { from, to }
    const range = { from: from.toISOString(), to: to.toISOString() }
    const graph: Graph = {
      version: 1,
      range,
      generatedAt: to.toISOString(),
      sessions: [],
      edges: [],
      blobs: { private: "unneeded synthetic body" },
      images: {},
      warnings: ["<synthetic>"],
    }
    const cache = createBoardSnapshot(dir, "scope A")
    assertEquals(await cache.read(period, false), null)
    await cache.write(graph)
    const [name] = await readdir(dir)
    assert(name)
    const file = path.join(dir, name)
    assertEquals((await stat(dir)).mode & 0o777, 0o700)
    assertEquals((await stat(file)).mode & 0o777, 0o600)
    assert(!(await readFile(file, "utf8")).includes(graph.blobs["private"] ?? ""))
    const hit = await cache.read(period, false)
    assert(hit)
    assertEquals(hit.range, range)
    assertEquals(JSON.parse(hit.json), { ...graph, blobs: {} })
    assertEquals(await createBoardSnapshot(dir, "scope B").read(period, false), null)
    const shifted = { from: new Date(+from + 2000), to: new Date(+to + 2000) }
    assertEquals(await cache.read(shifted, false), null)
    assertEquals(await cache.read(shifted, true), hit)
    assertEquals(await cache.read({ from, to: shifted.to }, true), null)
    assertEquals(await cache.read({ from: new Date(+from + 660000), to: new Date(+to + 660000) }, true), null)
    await Promise.all([cache.write(graph), cache.write({ ...graph, warnings: ["second"] })])
    assertEquals(await readdir(dir), [name])
    assert(await cache.read(period, false))
    const bytes = await readFile(file)
    bytes[bytes.length - 2] = 0
    await writeFile(file, bytes)
    assertEquals(await cache.read(period, false), null)
    await cache.write(graph)
    const expired = new Date(Date.now() - 11 * 60_000)
    await utimes(file, expired, expired)
    assertEquals(await cache.read(shifted, true), null)
    assert(await cache.read(period, false))
    await truncate(file, 128 * 1024 * 1024 + 1)
    assertEquals(await cache.read(period, false), null)
    const serialized = JSON.stringify({ ...graph, blobs: {} })
    await cache.write({
      ...graph,
      get sessions(): Graph["sessions"] {
        throw new Error("the caller already serialized the compact graph")
      },
    }, serialized)
    assertEquals((await cache.read(period, false))?.json, serialized)
    await chmod(dir, 0o755)
    assertEquals(await cache.read(period, false), null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

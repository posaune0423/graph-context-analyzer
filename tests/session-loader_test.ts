import { assertEquals, assertRejects } from "@std/assert"
import { test } from "@std/testing/bdd"
import path from "node:path"
import { createSessionLoader } from "../src/server/session-loader.ts"

test("cancelling active and queued session reads leaves the next request available", async () => {
  const root = await Deno.makeTempDir()
  const projects = path.join(root, "projects")
  const period = { from: new Date("2026-12-11T00:00:00Z"), to: new Date("2026-12-11T23:59:59Z") }
  try {
    await Deno.mkdir(path.join(projects, "sample"), { recursive: true })
    const file = path.join(projects, "sample", "example.jsonl")
    await Deno.writeTextFile(
      file,
      JSON.stringify({
        type: "user",
        timestamp: "2026-12-11T12:00:00Z",
        sessionId: "example",
        message: { role: "user", content: "Synthetic selected session" },
      }) + "\n",
    )
    await Deno.utime(file, period.to, period.to)
    const cache = path.join(root, "cache")
    const load = createSessionLoader({
      orcaDir: root,
      claudeRoots: [projects],
      codexRoots: [],
      botsDir: root,
      orcaAssets: null,
    }, cache)
    const active = new AbortController()
    const queued = new AbortController()
    const first = load(period, "claude:example", active.signal)
    const second = load(period, "claude:example", queued.signal)
    const firstRejected = assertRejects(() => first, DOMException)
    const secondRejected = assertRejects(() => second, DOMException)
    queued.abort()
    await secondRejected
    active.abort()
    await firstRejected
    const result = await load(period, "claude:example", new AbortController().signal)
    assertEquals(result.sessions[0]?.turns[0]?.prompt, "Synthetic selected session")
    if (Deno.build.os !== "windows") assertEquals((await Deno.stat(cache)).isDirectory, true)
  } finally {
    await Deno.remove(root, { recursive: true })
  }
})

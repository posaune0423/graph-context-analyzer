import { assert, assertEquals } from "@std/assert"
import { test } from "@std/testing/bdd"
import { mkdtempSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { gzipSync } from "node:zlib"
import { openTranscriptCache } from "../src/adapters/transcript-cache.ts"
import { readTranscripts } from "../src/adapters/parallel-reader.ts"
import { readTranscript } from "../src/adapters/transcript-worker.ts"
import { BlobStore } from "../src/lib/parts.ts"

test("a reopened private cache skips parsing and recovers from changes, corrupt entries and deletion", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "gta-transcript-cache-"))
  try {
    const dir = path.join(root, "cache")
    const job = { file: path.join(root, "example.jsonl"), provider: "claude" as const }
    const write = (prompt: string) =>
      writeFileSync(
        job.file,
        JSON.stringify({
          type: "user",
          timestamp: "2026-12-12T00:00:00Z",
          message: { role: "user", content: prompt },
        }),
      )
    write("before")
    let calls = 0
    const read = () => {
      const cache = openTranscriptCache(dir)
      assert(cache)
      try {
        return cache.read(job, () => {
          calls++
          const store = new BlobStore()
          return { file: job.file, result: readTranscript(job, store), blobs: store.blobs }
        })
      } finally {
        cache.close()
      }
    }
    const before = read()
    assertEquals(read(), before)
    assertEquals(calls, 1)
    assertEquals(statSync(dir).mode & 0o777, 0o700)
    const file = readdirSync(dir).find((name) => name.endsWith(".sqlite"))
    assert(file)
    const database = path.join(dir, file)
    assertEquals(statSync(database).mode & 0o777, 0o600)
    const db = new DatabaseSync(database)
    try {
      // Existing v0.3.0 installations have gzip rows under the same source stamp.
      db.prepare("UPDATE entries SET payload = ?").run(gzipSync(JSON.stringify(before)))
      assertEquals(read(), before)
      assertEquals(calls, 1)
      db.exec("UPDATE entries SET payload = X'00'")
    } finally {
      db.close()
    }
    assertEquals(read(), before)
    assertEquals(calls, 2)
    write("after!")
    assert(Object.values(read().blobs).includes("after!"))
    assertEquals(calls, 3)
    unlinkSync(job.file)
    assert(typeof read().result === "string")
    assertEquals(calls, 4)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("parallel reads reuse all cached sessions and their blobs across collections", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "gta-cache-pool-"))
  try {
    const dir = path.join(root, "cache")
    const jobs = Array.from({ length: 12 }, (_, i) => {
      const file = path.join(root, `session-${i}.jsonl`)
      writeFileSync(
        file,
        JSON.stringify({
          type: "user",
          timestamp: "2026-12-12T00:00:00Z",
          message: { role: "user", content: `prompt ${i}` },
        }),
      )
      return { file, provider: "claude" as const }
    })
    const coldStore = new BlobStore()
    const cold = await readTranscripts(jobs, coldStore, dir)
    const db = new DatabaseSync(path.join(dir, "transcripts.sqlite"), { readOnly: true })
    try {
      const rows = db.prepare("SELECT source, rowid FROM entries ORDER BY source")
      const initial = rows.all()
      assertEquals(initial.length, jobs.length)
      const warmStore = new BlobStore()
      const warm = await readTranscripts(jobs, warmStore, dir)
      assertEquals(warm, cold)
      assertEquals(warmStore.blobs, coldStore.blobs)
      assertEquals(rows.all(), initial)
    } finally {
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

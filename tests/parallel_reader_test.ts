import { assert } from "@std/assert"
import { test } from "@std/testing/bdd"
import { BlobStore } from "../src/lib/parts.ts"
import { readTranscripts, transcriptKey } from "../src/adapters/parallel-reader.ts"
import type { RawSession } from "../src/application/history.ts"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

function claudeTranscript(id: string): string {
  return [
    JSON.stringify({
      type: "attachment",
      attachment: {
        type: "instructions",
        files: [{ type: "Project", path: "/synthetic/AGENTS.md", content: "shared rules" }],
      },
    }),
    JSON.stringify({
      type: "user",
      timestamp: "2026-12-12T00:00:00Z",
      sessionId: id,
      message: { role: "user", content: `synthetic prompt ${id}` },
    }),
  ].join("\n") + "\n"
}

function codexTranscript(id: string): string {
  return JSON.stringify({
    type: "session_meta",
    payload: { id, instructions: "shared rules" },
  }) + "\n"
}

function isSession(value: RawSession | string): value is RawSession {
  return typeof value !== "string"
}

test("parallel transcript reads preserve jobs, deduplicate shared blobs, and remain reusable", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "gta-parallel-reader-"))
  try {
    const jobs = Array.from({ length: 16 }, (_, i) => {
      const provider = i === 1 ? "codex" as const : "claude" as const
      const file = path.join(
        root,
        provider === "codex"
          ? "rollout-2026-12-12T00-00-00-00000000-0000-4000-8000-000000000001.jsonl"
          : `session-${i}.jsonl`,
      )
      writeFileSync(file, provider === "codex" ? codexTranscript(`synthetic-${i}`) : claudeTranscript(`synthetic-${i}`))
      return { file, provider }
    })
    const store = new BlobStore()
    const first = await readTranscripts(jobs, store)
    assert(first.size === jobs.length, "every queued file should produce a result")
    for (const job of jobs) {
      const result = first.get(transcriptKey(job))
      assert(result && isSession(result), `expected parsed session for ${job.file}`)
      assert(
        result.base.some((part) => part.blob || part.items?.some((item) => item.blob)),
        "parsed context should reference stored blobs",
      )
    }

    const shared = Object.entries(store.blobs).filter(([, text]) => text === "shared rules")
    assert(shared.length === 1, "identical content from concurrent jobs should have one blob")
    const blobKey = shared[0]?.[0]
    assert(blobKey)
    for (const result of first.values()) {
      assert(isSession(result))
      assert(
        result.base.some((part) => part.blob === blobKey || part.items?.some((item) => item.blob === blobKey)),
        "references should use the shared blob key",
      )
    }

    // A later collection using the same store must finish after the pool has drained.
    const second = await readTranscripts(jobs.slice(0, 2), store)
    assert(second.size === 2)
    assert([...second.values()].every(isSession))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a missing file does not discard other jobs in the read pool", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "gta-parallel-reader-error-"))
  try {
    const good = path.join(root, "good.jsonl")
    const missing = path.join(root, "missing.jsonl")
    writeFileSync(good, claudeTranscript("still-readable"))
    const jobs = [
      { file: missing, provider: "claude" as const },
      ...Array.from({ length: 15 }, (_, i) => {
        const file = i === 0 ? good : path.join(root, `extra-${i}.jsonl`)
        if (i > 0) writeFileSync(file, claudeTranscript(`extra-${i}`))
        return { file, provider: "claude" as const }
      }),
    ]
    const results = await readTranscripts(jobs, new BlobStore())
    assert(results.size === jobs.length)
    assert(
      typeof results.get(transcriptKey({ file: missing, provider: "claude" })) === "string",
      "failed reads should be reported in their own result slot",
    )
    const goodResult = results.get(transcriptKey({ file: good, provider: "claude" }))
    assert(goodResult && isSession(goodResult), "other jobs should still be parsed after one read failure")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("one path can be read by both providers in sequential and parallel collections", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "gta-provider-jobs-"))
  try {
    const file = path.join(root, "shared.jsonl")
    writeFileSync(file, claudeTranscript("synthetic") + codexTranscript("synthetic"))
    const jobs = [{ file, provider: "claude" as const }, { file, provider: "codex" as const }]
    const batches = [jobs, [...jobs, ...jobs]]
    for (const results of await Promise.all(batches.map((batch) => readTranscripts(batch, new BlobStore())))) {
      assert(results.size === 2)
      assert(new Set([...results.values()].filter(isSession).map((s) => s.provider)).size === 2)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

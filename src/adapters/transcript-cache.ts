import { Buffer } from "node:buffer"
import { closeSync, lstatSync, mkdirSync, openSync, statSync } from "node:fs"
import path from "node:path"
import process from "node:process"
import { DatabaseSync } from "node:sqlite"
import { constants, gunzipSync, zstdCompressSync, zstdDecompressSync } from "node:zlib"
import type { ParseJob, ParseReply } from "./transcript-worker.ts"

// Bump when the parser output or blob limits change.
const FORMAT = 1
const MAX_REPLY = 64 * 1024 * 1024

function stamp(job: ParseJob): string {
  const { dev, ino, size, mtimeNs, ctimeNs } = statSync(job.file, { bigint: true })
  return [FORMAT, job.provider, dev, ino, size, mtimeNs, ctimeNs].join(":")
}

interface TranscriptCache {
  read(job: ParseJob, parse: () => ParseReply): ParseReply
  close(): void
}

export function openTranscriptCache(dir: string | undefined): TranscriptCache | undefined {
  if (!dir || !process.getuid) return
  let connection: DatabaseSync | undefined
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const directory = lstatSync(dir)
    const uid = process.getuid()
    if (!directory.isDirectory() || directory.uid !== uid || (directory.mode & 0o077)) return
    const file = path.join(dir, "transcripts.sqlite")
    try {
      closeSync(openSync(file, "wx", 0o600))
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
    }
    const info = lstatSync(file)
    if (!info.isFile() || info.nlink !== 1 || info.uid !== uid || (info.mode & 0o077)) return
    const db = connection = new DatabaseSync(file)
    db.exec(`
      PRAGMA busy_timeout = 250;
      PRAGMA page_size = 4096;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA max_page_count = 131072;
      CREATE TABLE IF NOT EXISTS entries (source TEXT PRIMARY KEY, stamp TEXT NOT NULL, payload BLOB NOT NULL);
    `)
    const get = db.prepare("SELECT payload FROM entries WHERE source = ? AND stamp = ?")
    const put = db.prepare("INSERT OR REPLACE INTO entries (source, stamp, payload) VALUES (?, ?, ?)")
    const usage = db.prepare("SELECT page_count - freelist_count AS used FROM pragma_page_count, pragma_freelist_count")
    return {
      close: () => db.close(),
      read(job, parse): ParseReply {
        let before: string
        try {
          before = stamp(job)
        } catch {
          return parse()
        }
        try {
          const payload = get.get(job.file, before)?.["payload"]
          if (payload instanceof Uint8Array) {
            const decompress = payload[0] === 0x1f && payload[1] === 0x8b ? gunzipSync : zstdDecompressSync
            const reply = JSON.parse(decompress(payload, { maxOutputLength: MAX_REPLY }).toString())
            if (reply.file === job.file && reply.result?.provider === job.provider && reply.blobs) return reply
          }
        } catch {
          // A corrupt entry or busy database is a cache miss.
        }
        const reply = parse()
        try {
          if (typeof reply.result === "string" || before !== stamp(job)) return reply
          const json = JSON.stringify(reply)
          if (Buffer.byteLength(json) > MAX_REPLY) return reply
          const payload = zstdCompressSync(json, { params: { [constants.ZSTD_c_compressionLevel]: 1 } })
          if (payload.length > 8 * 1024 * 1024) return reply
          // Leave 32 MiB for concurrent inserts below the 512 MiB database limit.
          if (Number(usage.get()?.["used"]) >= 122880) {
            db.exec(`DELETE FROM entries WHERE rowid IN
              (SELECT rowid FROM entries ORDER BY rowid LIMIT (SELECT max(1, count(*) / 8) FROM entries))`)
          }
          put.run(job.file, before, payload)
        } catch {
          // Full, busy or read-only caches never prevent collecting the source.
        }
        return reply
      },
    }
  } catch {
    connection?.close()
    return
  }
}

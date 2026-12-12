import { Buffer } from "node:buffer"
import { createHash, randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { lstat, mkdir, open, rename, rm } from "node:fs/promises"
import path from "node:path"
import process from "node:process"
import type { Period } from "../application/history.ts"
import type { Graph } from "../lib/contract.ts"

const FORMAT = 1
const MAX_SIZE = 128 * 1024 * 1024
const MAX_AGE = 10 * 60_000
const HEADER_SIZE = 1024

interface Snapshot {
  json: string
  range: Graph["range"]
}

export function createBoardSnapshot(dir: string, scope: string): {
  read(period: Period, rolling: boolean): Promise<Snapshot | null>
  write(graph: Graph, serialized?: string): Promise<void>
} {
  const file = path.join(dir, "board.snapshot")
  const scopeKey = createHash("sha256").update(scope).digest("hex")
  async function privateDir(): Promise<boolean> {
    if (!process.getuid) return false
    const info = await lstat(dir)
    return info.isDirectory() && info.uid === process.getuid() && (info.mode & 0o077) === 0
  }

  return {
    async read(period, rolling): Promise<Snapshot | null> {
      try {
        if (!await privateDir()) return null
        const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        try {
          const info = await fd.stat()
          if (
            !info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() ||
            (info.mode & 0o077) || info.size > MAX_SIZE
          ) return null
          // Read only the small header until we know that the requested period and source match.
          const header = Buffer.alloc(HEADER_SIZE)
          const { bytesRead } = await fd.read(header, 0, header.length, 0)
          const end = header.indexOf(10, 65)
          if (header[64] !== 10 || end < 0 || end >= bytesRead) return null
          const meta = JSON.parse(header.toString("utf8", 65, end))
          if (meta.format !== FORMAT || meta.scope !== scopeKey) return null
          const from = Date.parse(meta.from)
          const to = Date.parse(meta.to)
          if (rolling) {
            const drift = period.to.getTime() - to
            const age = Date.now() - info.mtimeMs
            if (
              age > MAX_AGE || drift < 0 || drift > MAX_AGE ||
              to - from !== period.to.getTime() - period.from.getTime()
            ) return null
          } else if (from !== period.from.getTime() || to !== period.to.getTime()) return null
          const bytes = await fd.readFile()
          const checksum = createHash("sha256").update(bytes.subarray(65)).digest("hex")
          if (checksum !== header.toString("ascii", 0, 64)) return null
          return { json: bytes.toString("utf8", end + 1), range: { from: meta.from, to: meta.to } }
        } finally {
          await fd.close()
        }
      } catch {
        return null
      }
    },
    async write(graph, serialized): Promise<void> {
      try {
        await mkdir(dir, { recursive: true, mode: 0o700 })
        if (!await privateDir()) return
        const header = JSON.stringify({ format: FORMAT, scope: scopeKey, ...graph.range }) + "\n"
        const json = serialized ?? JSON.stringify({ ...graph, blobs: {} })
        if (65 + Buffer.byteLength(header) + Buffer.byteLength(json) > MAX_SIZE) return
        const checksum = createHash("sha256").update(header).update(json).digest("hex")
        const temporary = path.join(dir, `.board-${randomUUID()}.tmp`)
        const fd = await open(temporary, "wx", 0o600)
        try {
          try {
            await fd.writeFile(`${checksum}\n${header}`)
            await fd.writeFile(json)
          } finally {
            await fd.close()
          }
          await rename(temporary, file)
        } finally {
          await rm(temporary, { force: true })
        }
      } catch {
        // The full collector remains available if the cache cannot be written.
      }
    },
  }
}

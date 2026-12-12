// deno-lint-ignore-file no-console -- This CLI entry point writes user-facing output and errors.
// Collect local agent conversations in a time range and write the board as one HTML file.
import { closeSync, fchmodSync, mkdirSync, openSync, statSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import process from "node:process"
import { parseArgs } from "node:util"
import { accountSelection, range } from "../application/query.ts"
import { openBrowser, RANGE_OPTIONS, SOURCE_OPTIONS, SOURCE_USAGE, sources } from "../lib/cli.ts"
import type { AccountId } from "../lib/contract.ts"
import { accountExport } from "../application/export.ts"
import { collect } from "../adapters/local-history.ts"
import { renderBoard } from "../lib/render.ts"

const USAGE =
  `Usage: gta build [--from <time>] [--to <time>] [--last <N>m|h|d] [--out <file.html>] [--json <file.json>] [--open]

Times are local: 2026-12-11, "2026-12-11 09:30", or ISO 8601. A bare date in --to means the end of that day.
Default range: the last 24 hours. Default output: ~/.cache/graph-context-analyzer/<from>_<to>.html
To pick periods from the board's calendar instead, run gta serve.

${SOURCE_USAGE}`

/** `gta build`: collect a range once and write the board as one self-contained HTML file. */
export async function build(argv: string[]): Promise<void> {
  const { values: args } = parseArgs({
    args: argv,
    options: {
      ...RANGE_OPTIONS,
      ...SOURCE_OPTIONS,
      out: { type: "string" },
      json: { type: "string" },
      open: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  })

  if (args.help) {
    console.log(USAGE)
    return
  }

  let from: Date
  let to: Date
  let roots: ReturnType<typeof sources>
  let accounts: Set<AccountId>
  try {
    ;({ from, to } = range(args))
    roots = sources(args)
    accounts = accountSelection(args.account ?? [])
  } catch (err) {
    console.error(`${(err as Error).message}\n\n${USAGE}`)
    process.exit(2)
  }

  const stamp = (d: Date) => {
    const p = (n: number) => String(n).padStart(2, "0")
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
  }

  const graph = accountExport(await collect({ from, to, ...roots }), accounts)

  const out = path.resolve(
    args.out ?? path.join(os.homedir(), ".cache", "graph-context-analyzer", `${stamp(from)}_${stamp(to)}.html`),
  )
  /** Transcript text is private: owner-only, also when the file already existed with wider permissions. */
  function writePrivate(file: string, text: string): void {
    const fd = openSync(file, "w", 0o600)
    try {
      fchmodSync(fd, 0o600)
      writeFileSync(fd, text)
    } finally {
      closeSync(fd)
    }
  }

  mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 }) // mode applies only to folders created here
  writePrivate(out, await renderBoard(graph))
  if (args.json) writePrivate(path.resolve(args.json), JSON.stringify(graph))

  const count = <T>(xs: T[], key: (x: T) => string) =>
    Object.entries(Object.groupBy(xs, key))
      .map(([k, v]) => `${k} ${v?.length ?? 0}`)
      .join(", ")
  console.log(`range     ${from.toLocaleString()} \u2013 ${to.toLocaleString()}`)
  console.log(
    `sessions  ${graph.sessions.length} (${count(graph.sessions, (s) => s.provider)}; ${
      count(graph.sessions, (s) => s.role)
    })`,
  )
  console.log(`turns     ${graph.sessions.reduce((n, s) => n + s.turns.length, 0)}`)
  console.log(`edges     ${graph.edges.length}${graph.edges.length ? ` (${count(graph.edges, (e) => e.kind)})` : ""}`)
  for (const w of graph.warnings) console.log(`warning   ${w}`)
  console.log(`board     ${out} (${(statSync(out).size / 1_048_576).toFixed(1)} MB)`)

  if (args.open) openBrowser(out)
}

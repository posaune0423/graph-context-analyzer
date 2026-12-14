// deno-lint-ignore-file no-console -- This CLI entry point writes user-facing output and errors.
// Serve the board on localhost so its calendar can load any period: GET / renders, GET /graph.json collects,
// GET /blob/<key>?from=&to= returns one transcript text the panel asks for, collecting the period again on a miss.
import { createHash } from "node:crypto"
import os from "node:os"
import path from "node:path"
import process from "node:process"
import { parseArgs } from "node:util"
import { accountSelection, range } from "../application/query.ts"
import { openBrowser, RANGE_OPTIONS, SOURCE_OPTIONS, SOURCE_USAGE, sources } from "../lib/cli.ts"
import type { AccountId } from "../lib/contract.ts"
import { collect } from "../adapters/local-history.ts"
import { canonicalPath } from "../lib/accounts.ts"
import { createBoardSnapshot } from "../server/board-snapshot.ts"
import { createBoardHandler } from "../server/handler.ts"
import { createSessionLoader } from "../server/session-loader.ts"
import { HOSTNAME, listen } from "../server/listen.ts"

const USAGE = `Usage: gta [serve] [--from <time>] [--to <time>] [--last <N>m|h|d] [--port <n>] [--open | --no-open]

Serves the board at http://127.0.0.1:<port>/ (default 4823; 0 picks a free port). The first view shows the
last 7 days by default. Use the range flags or the calendar to choose another period. Only this machine can connect.
Running gta opens the board in your browser. Use gta --no-open or gta serve to start only the server.

${SOURCE_USAGE}`

/** `gta serve`: keep a local server so the board's calendar can load any period. */
export async function serve(argv: string[]): Promise<void> {
  const { values: args } = parseArgs({
    args: argv,
    allowNegative: true,
    options: {
      ...RANGE_OPTIONS,
      ...SOURCE_OPTIONS,
      port: { type: "string", default: "4823" },
      open: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  })

  if (args.help) {
    console.log(USAGE)
    return
  }

  // The first view's range, so a bad flag fails now rather than on the first request.
  let roots: ReturnType<typeof sources>
  let accounts: Set<AccountId>
  try {
    range(args)
    roots = sources(args)
    accounts = accountSelection(args.account ?? [])
  } catch (err) {
    console.error(`${(err as Error).message}\n\n${USAGE}`)
    process.exit(2)
  }

  const cacheRoot = path.join(
    process.env["XDG_CACHE_HOME"] || path.join(os.homedir(), ".cache"),
    "graph-context-analyzer",
  )
  const scope = createHash("sha256").update(JSON.stringify([
    canonicalPath(roots.orcaDir),
    roots.claudeRoots.map(canonicalPath),
    roots.codexRoots.map(canonicalPath),
    canonicalPath(roots.botsDir),
    roots.orcaAssets && canonicalPath(roots.orcaAssets),
    [...(roots.accountLabels ?? [])],
  ])).digest("hex")
  const cacheDir = path.join(cacheRoot, "transcripts-v1")
  let port = Number(args.port)
  const handle = createBoardHandler({
    port: () => port,
    defaultPeriod: () => range(args),
    accounts,
    snapshot: createBoardSnapshot(path.join(cacheRoot, "board-v1"), scope),
    rolling: !args.from && !args.to,
    preview: (period, previewAccounts) => collect({ ...period, ...roots, overview: true, previewAccounts }),
    session: createSessionLoader(roots, cacheDir),
    load: (period) => collect({ ...period, ...roots, cacheDir }),
  })
  try {
    port = await listen(port, handle)
  } catch {
    port = await listen(0, handle) // the port is taken: let the system pick one
  }

  const url = new URL(`http://${HOSTNAME}:${port}/`).href
  console.log(`board     ${url}`)
  if (args.open) openBrowser(url)
}

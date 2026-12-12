// deno-lint-ignore-file no-console -- This CLI entry point writes user-facing output and errors.
// Serve the board on localhost so its calendar can load any period: GET / renders, GET /graph.json collects,
// GET /blob/<key>?from=&to= returns one transcript text the panel asks for, collecting the period again on a miss.
import process from "node:process"
import { parseArgs } from "node:util"
import { accountSelection, range } from "../application/query.ts"
import { openBrowser, RANGE_OPTIONS, SOURCE_OPTIONS, SOURCE_USAGE, sources } from "../lib/cli.ts"
import type { AccountId } from "../lib/contract.ts"
import { collect } from "../adapters/local-history.ts"
import { createBoardHandler } from "../server/handler.ts"
import { HOSTNAME, listen } from "../server/listen.ts"

const USAGE = `Usage: gta [serve] [--from <time>] [--to <time>] [--last <N>m|h|d] [--port <n>] [--open]

Serves the board at http://127.0.0.1:<port>/ (default 4823; 0 picks a free port). The first view shows the
last 7 days by default. Use the range flags or the calendar to choose another period. Only this machine can connect.

${SOURCE_USAGE}`

/** `gta serve`: keep a local server so the board's calendar can load any period. */
export async function serve(argv: string[]): Promise<void> {
  const { values: args } = parseArgs({
    args: argv,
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

  let port = Number(args.port)
  const handle = createBoardHandler({
    port: () => port,
    defaultPeriod: () => range(args),
    accounts,
    preview: (period, previewAccounts) => collect({ ...period, ...roots, previewLimit: 3, previewAccounts }),
    load: (period) => collect({ ...period, ...roots }),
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

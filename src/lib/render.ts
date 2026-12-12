import type { Period } from "../application/history.ts"
import type { AccountId, Graph } from "./contract.ts"
import { boardTemplate } from "./board-template.ts"

const DATA_TAG = /<script type="application\/json" id="graph-data">[\s\S]*?<\/script>/
let template: Promise<string> | undefined

/** Bundle board.ts and inline it, board.css and the graph into index.html so the file opens on its own. */
export async function renderBoard(
  graph: Graph | string,
  { live = false, preview = false, accounts = [], refresh }: {
    live?: boolean
    preview?: boolean
    accounts?: Iterable<AccountId>
    refresh?: Period
  } = {},
): Promise<string> {
  template ??= boardTemplate().catch((error) => {
    template = undefined
    throw error
  })
  const html = await template
  if (!DATA_TAG.test(html)) throw new Error("board/index.html must contain the graph-data script tag")
  // Escape literal less-than signs so transcript text cannot close the script element.
  const json = (typeof graph === "string" ? graph : JSON.stringify(graph)).replaceAll("<", "\\u003c")
  const accountIds = encodeURIComponent([...accounts].join(" "))
  const mode = `${live ? ' data-live="1"' : ""}${preview ? ' data-preview="1"' : ""}${
    accountIds ? ` data-accounts="${accountIds}"` : ""
  }`
  const period = refresh
    ? ` data-refresh-from="${refresh.from.toISOString()}" data-refresh-to="${refresh.to.toISOString()}"`
    : ""
  return html.replace(
    DATA_TAG,
    () => `<script type="application/json" id="graph-data"${mode}${period}>${json}</script>`,
  )
}

import { Buffer } from "node:buffer"
import { readFileSync } from "node:fs"
import path from "node:path"
import { build, type Plugin } from "esbuild"
import type { AccountId, Graph } from "./contract.ts"

const BOARD_DIR = new URL("../board/", import.meta.url)

const CSS_TAG = '<link rel="stylesheet" href="board.css">'
const JS_TAG = '<script src="board.js"></script>'
const DATA_TAG = /<script type="application\/json" id="graph-data">[\s\S]*?<\/script>/

const MIME: Record<string, string> = { ".svg": "image/svg+xml", ".png": "image/png" }

async function readAsset(url: URL): Promise<Buffer> {
  if (url.protocol === "file:") return readFileSync(url)
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Could not read board asset ${url}: HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

/** Use the same asset URLs in a checkout, an npm install, and a versioned JSR package. */
const boardAssets: Plugin = {
  name: "board-assets",
  setup(build): void {
    build.onResolve({ filter: /^(file|https?):\/\// }, ({ path }) => ({ path, namespace: "board" }))
    build.onResolve({ filter: /^\./, namespace: "board" }, ({ path, importer }) => ({
      path: new URL(path, importer).href,
      namespace: "board",
    }))
    build.onLoad({ filter: /./, namespace: "board" }, async ({ path: file }) => {
      const url = new URL(file)
      const contents = await readAsset(url)
      const mime = MIME[path.extname(url.pathname)]
      if (!mime) return { contents, loader: "ts" }
      const data = `data:${mime};base64,${contents.toString("base64")}`
      return { contents: `export default ${JSON.stringify(data)}`, loader: "js" }
    })
  },
}

/** Bundle board.ts and inline it, board.css and the graph into index.html so the file opens on its own. */
export async function renderBoard(
  graph: Graph,
  { live = false, preview = false, accounts = [] }: {
    live?: boolean
    preview?: boolean
    accounts?: Iterable<AccountId>
  } = {},
): Promise<string> {
  const html = (await readAsset(new URL("index.html", BOARD_DIR))).toString("utf8")
  for (const tag of [CSS_TAG, JS_TAG]) {
    if (!html.includes(tag)) throw new Error(`board/index.html must contain ${tag}`)
  }
  if (!DATA_TAG.test(html)) throw new Error("board/index.html must contain the graph-data script tag")

  const css = (await readAsset(new URL("board.css", BOARD_DIR))).toString("utf8")
  const result = await build({
    entryPoints: [new URL("board.ts", BOARD_DIR).href],
    platform: "browser",
    bundle: true,
    write: false,
    format: "iife",
    minifyWhitespace: true,
    plugins: [boardAssets],
  })
  const [bundle] = result.outputFiles
  if (!bundle) throw new Error("esbuild produced no board bundle")
  const js = bundle.text.replaceAll("</script", "<\\/script")

  // "<" escaped as < keeps transcript text from closing the script element.
  const json = JSON.stringify(graph).replaceAll("<", "\\u003c")
  const accountIds = encodeURIComponent([...accounts].join(" "))
  const mode = `${live ? ' data-live="1"' : ""}${preview ? ' data-preview="1"' : ""}${
    accountIds ? ` data-accounts="${accountIds}"` : ""
  }`
  // Function replacers: the inlined text may contain "$&" and similar patterns.
  return (
    html
      .replace(CSS_TAG, () => `<style>\n${css}\n</style>`)
      // data-live tells the board a server (`gta serve`) can collect other periods for it.
      .replace(DATA_TAG, () => `<script type="application/json" id="graph-data"${mode}>${json}</script>`)
      .replace(JS_TAG, () => `<script>\n${js}\n</script>`)
  )
}

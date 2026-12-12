import { accountSelection, range } from "../application/query.ts"
import { isAccountId } from "../lib/account-filter.ts"
import type { AccountId, Graph } from "../lib/contract.ts"
import { accountExport } from "../application/export.ts"
import { renderBoard } from "../lib/render.ts"
import type { GraphLoader, Period } from "../application/history.ts"
import type { createBoardSnapshot } from "./board-snapshot.ts"
import { createBlobCache } from "./blob-cache.ts"

interface BoardHandlerOptions {
  port: () => number
  defaultPeriod: () => Period
  accounts: Set<AccountId>
  load: GraphLoader
  preview?: (period: Period, accounts: ReadonlySet<AccountId>) => Promise<Graph>
  session?: (period: Period, id: string, signal: AbortSignal) => Promise<Graph>
  snapshot?: ReturnType<typeof createBoardSnapshot>
  rolling?: boolean
  blobCapacity?: number
}

export function createBoardHandler(options: BoardHandlerOptions): (req: Request) => Promise<Response> {
  const { accounts } = options
  // A warm board can request a blob while the same full graph is refreshing.
  const pending = new Map<string, Promise<Graph>>()
  const load: GraphLoader = (period) => {
    const id = `${period.from.getTime()}/${period.to.getTime()}`
    const existing = pending.get(id)
    if (existing) return existing
    const request = options.load(period).finally(() => pending.delete(id))
    pending.set(id, request)
    return request
  }
  const cache = createBlobCache(load, options.blobCapacity)

  /** Only loopback names with this port: a page that rebinds its own host name to 127.0.0.1 is refused. */
  function fromLoopback(req: Request): boolean {
    const host = req.headers.get("host") ?? ""
    // Clients leave out the default port, so on port 80 a bare loopback name is this server too.
    const port = options.port()
    const ports = port === 80 ? [":80", ""] : [`:${port}`]
    return ["127.0.0.1", "localhost", "[::1]"].some((name) => ports.some((port) => host === `${name}${port}`))
  }

  return async function handle(req: Request): Promise<Response> {
    if (!fromLoopback(req)) return new Response("forbidden", { status: 403 })
    const url = new URL(req.url)
    if (req.method !== "GET") return new Response("not found", { status: 404 })
    if (url.pathname.startsWith("/blob/")) {
      let text: string | undefined
      try {
        const key = decodeURIComponent(url.pathname.slice("/blob/".length))
        text = cache.get(key)
        if (text === undefined && url.searchParams.get("from")) {
          text = await cache.refill(key, range({ from: url.searchParams.get("from"), to: url.searchParams.get("to") }))
        }
      } catch (err) {
        return Response.json({ error: (err as Error).message }, { status: 400 })
      }
      return text === undefined
        ? new Response("not found", { status: 404 })
        : new Response(text, { headers: { "content-type": "text/plain; charset=utf-8" } })
    }
    if (url.pathname !== "/" && url.pathname !== "/graph.json" && url.pathname !== "/session.json") {
      return new Response("not found", { status: 404 })
    }
    let period: Period
    let selection: Set<AccountId>
    try {
      const from = url.searchParams.get("from")
      const to = url.searchParams.get("to")
      period = from || to ? range({ from, to }) : options.defaultPeriod()
      selection = url.pathname === "/graph.json" && url.searchParams.has("account")
        ? accountSelection(url.searchParams.getAll("account").filter(Boolean))
        : accounts
    } catch (err) {
      return Response.json({ error: (err as Error).message }, { status: 400 })
    }
    try {
      if (url.pathname === "/session.json") {
        const id = url.searchParams.get("id")
        if (!id) return Response.json({ error: "Missing session ID" }, { status: 400 })
        if (!options.session) return new Response("not found", { status: 404 })
        const graph = await options.session(period, id, req.signal)
        return Response.json(cache.keep(graph))
      }
      if (url.pathname === "/graph.json") {
        const graph = await load(period)
        const selected = accountExport(graph, selection)
        if (url.searchParams.get("blobs") !== "0") return Response.json(selected)
        const compact = cache.keep(selected)
        const json = JSON.stringify(compact)
        if (!selection.size) void options.snapshot?.write(compact, json)
        return new Response(json, { headers: { "content-type": "application/json" } })
      }
      const initialAccounts = url.searchParams.has("account")
        ? new Set(url.searchParams.getAll("account").filter(isAccountId))
        : accounts
      const rolling = !!options.rolling && !url.searchParams.has("from") && !url.searchParams.has("to")
      const snapshot = await options.snapshot?.read(period, rolling)
      const page = snapshot
        ? await renderBoard(snapshot.json, { live: true, preview: true, accounts, refresh: period })
        : await renderBoard(
          cache.keep(options.preview ? await options.preview(period, initialAccounts) : await load(period)),
          {
            live: true,
            preview: !!options.preview,
            accounts,
          },
        )
      return new Response(page, {
        headers: { "content-type": "text/html; charset=utf-8" },
      })
    } catch (err) {
      if (req.signal.aborted) return new Response(null, { status: 499 })
      // deno-lint-ignore no-console -- Log failures for the operator while the response stays generic.
      console.error(err)
      return Response.json({ error: (err as Error).message }, { status: 500 })
    }
  }
}

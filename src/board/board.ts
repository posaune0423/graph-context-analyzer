// Entry point: read the inlined graph, build the world, then draw it on one canvas. Pan, zoom, drag, hover
// and select change a little state and ask for a frame; each frame draws what is in view at the detail the
// scale allows. A period or filter change rebuilds the world.
import { byAccount, forProvider, isAccountId } from "../lib/account-filter.ts"
import type { AccountId, Graph, Provider } from "../lib/contract.ts"
import { type Day, endOf, startOf } from "./calendar.ts"
import { BAR, type Card, CARD_W, HEAD_H, HEAD_Y, type Level, levelOf, ROW_H, ROWS_Y, setExpanded } from "./cards.ts"
import { BoardData } from "./data.ts"
import { byId, h } from "./dom.ts"
import { draw, drawBackground, type Scene } from "./draw.ts"
import { edgeStyle } from "./edges.ts"
import {
  type AccountCount,
  accountCounts,
  byPeriod,
  byProvider,
  keepTarget,
  type Period,
  providerCounts,
} from "./filter.ts"
import { createHud } from "./hud.ts"
import { createFinder } from "./finder.ts"
import { compactTimeline, type NodeOrder, type Point, TIME_LABEL_HEIGHT } from "./layout.ts"
import { fmtEst, GROUPS, indexGraph, turnKey, viewSession } from "./model.ts"
import {
  type BarData,
  bars,
  blobKeys,
  detailedCandidatePanel,
  edgePanel,
  type PanelCtx,
  pendingSessionPanel,
  sessionPanel,
  type Target,
  turnPanel,
} from "./panel.ts"
import { arrange, bounds, buildWorld, type Hit, hitAt, moved, raise, type World } from "./world.ts"

const TIME_GUTTER = 106
const MIN_K = 0.01
const MAX_K = 3
const ANIM_MS = 200
const PREFETCH_MS = 150 // hovering this long fetches what the panel would show

const data = byId("graph-data")
/** Served by `gta serve`: a period change fetches graph.json and blob text loads per item. A static file holds both. */
const live = data.dataset["live"] === "1"
const initialQuery = new URLSearchParams(location.search)
const defaults = decodeURIComponent(data.dataset["accounts"] ?? "")
  .split(" ")
  .filter(isAccountId)
const accounts = new Set(initialQuery.has("account") ? initialQuery.getAll("account").filter(isAccountId) : defaults)

const board = byId("board")
const toolbar = byId("finder")
const sort = byId<HTMLSelectElement>("node-order")
const canvas = byId<HTMLCanvasElement>("canvas")
const panel = byId("panel")
const tip = byId("tip")
const zoomLabel = byId("zoom-pct")
const announce = byId("announce")
const ctx = canvas.getContext("2d", { alpha: false }) as CanvasRenderingContext2D
const refreshFrom = data.dataset["refreshFrom"]
const refreshTo = data.dataset["refreshTo"]
const refreshPeriod =
  refreshFrom && refreshTo && Number.isFinite(Date.parse(refreshFrom)) && Number.isFinite(Date.parse(refreshTo))
    ? { from: refreshFrom, to: refreshTo }
    : null

// Filter state: the loaded graph is cut to the period, providers and accounts.
const client = new BoardData(data.textContent ?? "", {
  ...(live ? { request: (url: string, options?: RequestInit) => fetch(url, options) } : {}),
  ...(refreshPeriod ? { initialBlobRange: refreshPeriod } : {}),
})
data.textContent = "" // the parsed graph is the copy that counts
let preview = live && data.dataset["preview"] === "1"
let refreshingSaved = preview && refreshPeriod !== null
const previewStatus = byId("preview-status")
const previewMessage = byId("preview-message")
const previewRetry = byId<HTMLButtonElement>("preview-retry")
let requestedPeriod: Period = client.graph.range
previewRetry.addEventListener("click", () => void load(requestedPeriod))
let period: Period = client.graph.range
const hidden = new Set<Provider>()
let counts: [Provider, number][] = []
let accountGroups = new Map<Provider, AccountCount[]>()
let loading: AbortController | null = null
let loadError: string | null = null
let world: World
let pendingSession: { id: string; graph: Graph } | null = null
let pendingSessionError: string | null = null
let pendingSessionRequest: { id: string; controller: AbortController } | null = null
let previewAnchor: string | null = null

const compactLayout = matchMedia("(max-width: 600px)")
const hudElement = byId("hud")
const hudBottom = () => hudElement.getBoundingClientRect().bottom
const hudControls = byId("hud-controls")
const hudToggle = byId<HTMLButtonElement>("hud-toggle")
const hud = createHud(hudControls, byId("cal"), byId("account-menu"), {
  pickDays,
  toggleProvider,
  toggleAccount,
  resetAccounts,
})

function setHudOpen(open: boolean): void {
  if (!open) hud.closeOverlay(false)
  hudControls.hidden = !open
  hudToggle.setAttribute("aria-expanded", String(open))
}
setHudOpen(!compactLayout.matches)
hudToggle.addEventListener("click", () => setHudOpen(hudControls.hidden === true))

function renderHud(): void {
  previewStatus.hidden = !preview
  if (preview) {
    previewMessage.textContent = loadError
      ? refreshingSaved ? "Could not update the saved board." : "Could not load the full range."
      : refreshingSaved
      ? "Updating saved board\u2026"
      : client.graph.sessions.length
      ? "Analyzing candidate sessions\u2026"
      : "Finding candidate sessions\u2026"
    previewRetry.hidden = !loadError
  }
  hud.render({
    shown: world.graph,
    views: world.views.values(),
    period,
    limits: live ? null : client.graph.range,
    providers: counts,
    hidden,
    accountGroups,
    accounts,
    loading: loading !== null,
    error: loadError,
  })
}

const finder = createFinder(() => world, go, () => requestDraw())
const aspect = () => innerWidth / Math.max(1, innerHeight - hudBottom())
const nodeOrder = (): NodeOrder => sort.value === "oldest" || sort.value === "newest" ? sort.value : "graph"

function clearPointing(): void {
  hideTip()
  setHover(null)
  focus = null
  if (gesture) [gesture.card, gesture.hit] = [null, null]
}

sort.addEventListener("focus", finder.close)
sort.addEventListener("change", () => {
  clearPointing()
  arrange(world, aspect(), nodeOrder())
  fit(false)
})

function rebuild(): void {
  const inPeriod = byPeriod(client.graph, period)
  counts = providerCounts(inPeriod)
  accountGroups = accountCounts(inPeriod)
  clearPointing()
  world = buildWorld(byAccount(byProvider(inPeriod, hidden), accounts), aspect(), compactLayout.matches, nodeOrder())
  finder.refresh()
  select(keepTarget(selected, world.graph))
  renderHud()
}

function pickDays(a: Day, b: Day): void {
  const from = startOf(a).getTime()
  const to = endOf(b).getTime()
  if (live) return void load({ from: new Date(from).toISOString(), to: new Date(to).toISOString() })
  // Days at either end of the collected range keep its exact bound, so picking all of it filters nothing.
  const { range } = client.graph
  period = {
    from: from > Date.parse(range.from) ? new Date(from).toISOString() : range.from,
    to: to < Date.parse(range.to) ? new Date(to).toISOString() : range.to,
  }
  rebuild()
  fit(false)
}

/** Live mode: collect the period on the server, without blob text. The old board stays until the new graph arrives. */
async function load(p: Period, initial = false): Promise<void> {
  requestedPeriod = p
  const startView = { ...view }
  loading?.abort()
  const ctrl = new AbortController()
  loading = ctrl
  loadError = null
  renderHud()
  try {
    const graph = await client.loadRange(p, ctrl.signal)
    if (ctrl.signal.aborted) return
    period = graph.range
    if (!initial) saveQuery(period)
    pendingSessionRequest?.controller.abort()
    pendingSessionRequest = null
    pendingSession = null
    pendingSessionError = null
    loading = null
    preview = false
    refreshingSaved = false
    const viewChanged = view.x !== startView.x || view.y !== startView.y || view.k !== startView.k
    const keepView = initial && (selected || previewAnchor || viewChanged)
    // Keep the same session under the reader when the full layout moves its card.
    const c = center()
    const anchor = keepView
      ? (selected && world.cards.get(selected.id)) ||
        (previewAnchor && !viewChanged ? world.cards.get(previewAnchor) : undefined) ||
        [...world.cards.values()].sort((a, b) =>
          Math.hypot(view.x + a.x * view.k - c.x, view.y + a.y * view.k - c.y) -
          Math.hypot(view.x + b.x * view.k - c.x, view.y + b.y * view.k - c.y)
        )[0]
      : undefined
    rebuild()
    const replacement = anchor && world.cards.get(anchor.view.s.id)
    if (anchor && replacement) {
      anim = null
      view.x += (anchor.x - replacement.x) * view.k
      view.y += (anchor.y - replacement.y) * view.k
      if (pinch) startPinch()
      requestDraw()
    } else fit(false)
    previewAnchor = null
    document.body.dataset["complete"] = "1"
  } catch (e) {
    if (ctrl.signal.aborted) return
    loading = null
    loadError = e instanceof Error ? e.message : String(e)
    renderHud()
  }
}

function saveQuery(range?: Period): void {
  const url = new URL(location.href)
  if (range) {
    url.searchParams.set("from", range.from)
    url.searchParams.set("to", range.to)
  }
  url.searchParams.delete("account")
  for (const account of accounts) url.searchParams.append("account", account)
  if (!accounts.size && defaults.length) url.searchParams.set("account", "")
  history.replaceState(history.state, "", url)
}

function toggleAccount(provider: Provider, id: AccountId, only: boolean): void {
  const list = accountGroups.get(provider) ?? []
  const chosen = forProvider(accounts, provider)
  const on = chosen.length ? new Set(chosen) : new Set(list.map((account) => account.id))
  if (only) {
    const alone = on.size === 1 && on.has(id)
    on.clear()
    if (!alone) on.add(id)
  } else if (!on.has(id)) on.add(id)
  else if (on.size > 1) on.delete(id)
  else return
  for (const account of chosen) accounts.delete(account)
  if (on.size && !list.every((account) => on.has(account.id))) {
    for (const account of on) accounts.add(account)
  }
  saveQuery()
  rebuild()
}

function resetAccounts(): void {
  accounts.clear()
  saveQuery()
  rebuild()
}

/** Hide or show one provider; with only, show that provider alone (again: show all). One stays on. */
function toggleProvider(p: Provider, only: boolean): void {
  const present = counts.map(([q]) => q)
  const others = present.filter((q) => q !== p)
  if (only) {
    const alone = !hidden.has(p) && others.every((q) => hidden.has(q))
    hidden.clear()
    if (!alone) { for (const q of others) hidden.add(q) }
  } else if (hidden.has(p)) hidden.delete(p)
  else if (others.some((q) => !hidden.has(q))) hidden.add(p)
  else return
  rebuild()
}

// View and frames. A frame is requested by whatever changes and draws at most once per display refresh.

type View = { x: number; y: number; k: number }
const view: View = { x: 0, y: 0, k: 1 }
const coarsePointer = matchMedia("(pointer: coarse)")
const paintedView: View = { ...view } // pointer hits follow the pixels in the last completed frame
const lastPan = { x: 0, y: 0 }
let raf = 0
let drawn: Level | null = null
let pct = ""

// A pan samples the original device pixels. A raster containing the whole graph can follow it anywhere.
let overview: { ctx: CanvasRenderingContext2D; x: number; y: number; k: number; dpr: number; whole: boolean } | null =
  null
let panning = false

const requestDraw = () => {
  // A content-only repaint (e.g. hover) must not move a rounded row out from under the pointer.
  if (overview?.k === view.k && lastPan.x === view.x && lastPan.y === view.y) {
    view.x = paintedView.x
    view.y = paintedView.y
  }
  overview = null
  panning = false
  raf ||= requestAnimationFrame(frame)
}

function requestPan(): void {
  panning = true
  raf ||= requestAnimationFrame(frame)
}

function coversWorld(s: Scene): boolean {
  const { x, y, k } = s.view
  // Include keyboard rings and the selected card's shadow beyond its body.
  const margin = 4 + (s.selCard ? 48 * k : 0)
  const inside = (b: ReturnType<typeof bounds>) =>
    x + b.x0 * k >= margin + (s.world.order !== "graph" && compactTimeline(k) ? TIME_GUTTER : 0) &&
    y + b.y0 * k >= margin + (s.world.order === "graph" ? 0 : TIME_LABEL_HEIGHT) &&
    x + b.x1 * k <= s.w - margin && y + b.y1 * k <= s.h - margin
  return inside(bounds(s.world)) && s.world.edgeViews.every((v) => inside(v.box))
}

function drawFrame(s: Scene, level: Level): void {
  Object.assign(paintedView, s.view)
  if (!panning || s.dragged || s.world.cards.size < 1000 || level !== "far") return draw(ctx, s, level)
  const { x, y, k } = s.view
  const { dpr } = s
  // Bound the extra RGBA backing store to 32 MiB, shrinking the overscan on Retina displays.
  const maxPixels = 8 * 1024 * 1024
  if (canvas.width * canvas.height > maxPixels) return draw(ctx, s, level)
  let pad = Math.ceil(128 * dpr)
  while ((canvas.width + 2 * pad) * (canvas.height + 2 * pad) > maxPixels) pad = Math.floor(pad / 2)
  const w = canvas.width + 2 * pad
  const h = canvas.height + 2 * pad
  if (
    !overview || overview.ctx.canvas.width !== w || overview.ctx.canvas.height !== h || overview.dpr !== dpr ||
    overview.k !== k ||
    (!overview.whole && (Math.abs(x - overview.x) * dpr > pad || Math.abs(y - overview.y) * dpr > pad))
  ) {
    const raster = overview?.ctx ?? document.createElement("canvas").getContext("2d", { alpha: false })
    if (!raster) return draw(ctx, s, level)
    if (raster.canvas.width !== w) raster.canvas.width = w
    if (raster.canvas.height !== h) raster.canvas.height = h
    const region = { ...s, w: w / dpr, h: h / dpr, view: { x: x + pad / dpr, y: y + pad / dpr, k } }
    draw(raster, region, level)
    overview = { ctx: raster, x, y, k, dpr, whole: coversWorld(region) }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  const dx = Math.round((x - overview.x) * dpr)
  const dy = Math.round((y - overview.y) * dpr)
  lastPan.x = x
  lastPan.y = y
  paintedView.x = overview.x + dx / dpr
  paintedView.y = overview.y + dy / dpr
  if (Math.abs(dx) > pad || Math.abs(dy) > pad) {
    // Match the dot phase in the translated raster at its nearest device pixel.
    drawBackground(ctx, { ...s, view: paintedView })
  }
  ctx.drawImage(overview.ctx.canvas, dx - pad, dy - pad)
}

function frame(now: number): void {
  raf = 0
  if (anim) stepAnimation(now)
  // Two samples per CSS pixel keep labels sharp while bounding the canvas fill cost on touchscreens.
  const dpr = Math.min(devicePixelRatio || 1, coarsePointer.matches ? 2 : Infinity)
  const [w, hgt] = [innerWidth, innerHeight]
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hgt * dpr)) {
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(hgt * dpr)
  }
  const level = levelOf(view.k, compactLayout.matches)
  drawFrame(scene(w, hgt, dpr), level)
  // The level is on the element for tests and styles; it changes in the frame the scale crosses a threshold.
  if (level !== drawn) canvas.dataset["level"] = drawn = level
  const p = `${Math.round(view.k * 100)}%`
  if (p !== pct) zoomLabel.textContent = pct = p
}

/** What the frame needs from the board's state; selection and hover resolve to the rows they point at now. */
function scene(w: number, hgt: number, dpr: number): Scene {
  const matches = finder.matches
  const t = matches ? null : selected
  const card = t && t.kind !== "edge" ? (world.cards.get(t.id) ?? null) : null
  const row = card && t?.kind === "turn"
    ? card.rows.findIndex((r) => r.kind === "turn" && r.view.turn.index === t.index)
    : -1
  const hv = hover
  const hoverRow = hv?.kind === "card" && hv.row !== null && actionable(hv.card, hv.row)
    ? { card: hv.card, row: hv.row }
    : null
  return {
    world,
    view,
    w,
    h: hgt,
    dpr,
    lit: matches ? null : lit,
    matches,
    activeMatch: finder.active,
    selCard: t?.kind === "session" ? card : null,
    selRow: card && row >= 0 ? { card, row } : null,
    selEdge: t?.kind === "edge" ? (world.edgeViewById.get(t.id) ?? null) : null,
    hoverRow,
    hoverEdge: hv?.kind === "edge" ? hv.v : null,
    dragged: gesture?.moved && gesture.card ? gesture.card : null,
    focus: focus && document.activeElement === canvas ? focus : null,
    onImage: requestDraw,
  }
}

addEventListener("resize", requestDraw)
coarsePointer.addEventListener("change", requestDraw)
// Moving the window to a screen with another pixel ratio redraws at the new density.
function watchDpr(): void {
  matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener(
    "change",
    () => {
      requestDraw()
      watchDpr()
    },
    { once: true },
  )
}
watchDpr()

const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k))
const visibleW = () => innerWidth - (panel.hidden || compactLayout.matches ? 0 : panel.offsetWidth)
const visibleBottom = () => panel.hidden || !compactLayout.matches ? innerHeight : panel.getBoundingClientRect().top
const center = () => ({ x: visibleW() / 2, y: (hudBottom() + visibleBottom()) / 2 })
// Leave neighboring cards in view on a phone. Manual pinch can still zoom all the way in.
const autoScaleLimit = () => compactLayout.matches ? Math.min(1, innerWidth * 0.62 / CARD_W) : 1

/** The view at scale k that keeps the world point under the screen point (px, py) where it is. */
function zoomedAt(from: View, px: number, py: number, k: number): View {
  const f = k / from.k
  return { k, x: px - (px - from.x) * f, y: py - (py - from.y) * f }
}

type Anim = { from: View; to: View; pivot: { x: number; y: number }; t0: number; ms: number }
let anim: Anim | null = null

/**
 * Ease to a view: scale changes geometrically and the world point under the pivot moves in a straight line,
 * so a zoom around a fixed point keeps that point still the whole way.
 */
function animateTo(to: View, ms = ANIM_MS, pivot = center()): void {
  anim = { from: { ...view }, to, pivot, t0: performance.now(), ms }
  requestDraw()
}

function stepAnimation(now: number): void {
  if (!anim) return
  const { from, to, pivot, t0, ms } = anim
  const t = Math.min(1, Math.max(0, (now - t0) / ms))
  const e = 1 - (1 - t) ** 3
  const c0 = { x: (pivot.x - from.x) / from.k, y: (pivot.y - from.y) / from.k }
  const c1 = { x: (pivot.x - to.x) / to.k, y: (pivot.y - to.y) / to.k }
  view.k = from.k * (to.k / from.k) ** e
  view.x = pivot.x - (c0.x + (c1.x - c0.x) * e) * view.k
  view.y = pivot.y - (c0.y + (c1.y - c0.y) * e) * view.k
  if (t < 1) requestDraw()
  else anim = null
}

function fit(animate = true): void {
  if (!world.cards.size) return requestDraw()
  const { x0, y0, x1, y1 } = bounds(world)
  const pad = 40
  const w = visibleW()
  let top = hudBottom() + pad
  let bottom = visibleBottom() - pad
  if (world.order !== "graph") {
    top += TIME_LABEL_HEIGHT
    bottom = Math.min(bottom, toolbar.getBoundingClientRect().top - 12)
  }
  const scale = (width: number) => clampK(Math.min(autoScaleLimit(), width / (x1 - x0), (bottom - top) / (y1 - y0)))
  let k = scale(w - pad * 2)
  let x = (w - (x1 - x0) * k) / 2
  if (world.order !== "graph" && compactTimeline(k)) {
    k = scale(w - TIME_GUTTER - 12)
    x = Math.max(TIME_GUTTER, (w - (x1 - x0) * k) / 2)
  }
  const to = { k, x: x - x0 * k, y: (top + bottom - (y1 - y0) * k) / 2 - y0 * k }
  if (animate) return animateTo(to)
  anim = null
  Object.assign(view, to)
  if (pinch) startPinch()
  requestDraw()
}

/** Keep the newest discovered card readable during the first scan; the fit control still shows every candidate. */
function focusLatestCandidate(): void {
  const from = Date.parse(period.from)
  const to = Date.parse(period.to)
  const recency = (card: Card) => Date.parse(card.view.s.endedAt)
  const rank = (at: number) => at >= from && at <= to ? 0 : at > to ? 1 : 2
  const latest = [...world.cards.values()]
    .filter((card) => card.view.pendingDetails)
    .sort((a, b) => {
      const aAt = recency(a)
      const bAt = recency(b)
      const byRange = rank(aAt) - rank(bAt)
      if (byRange) return byRange
      const byTime = rank(aAt) === 1 ? aAt - bAt : bAt - aAt
      return byTime || b.view.s.id.localeCompare(a.view.s.id)
    })[0]
  if (!latest) return
  previewAnchor = latest.view.s.id
  const k = clampK(Math.min(0.9, (visibleW() - 32) / CARD_W))
  const c = center()
  Object.assign(view, {
    k,
    x: c.x - (latest.x + CARD_W / 2) * k,
    y: c.y - (latest.y + HEAD_H / 2) * k,
  })
  requestDraw()
}

/** Ease to scale k around the middle of the free area. */
function zoomCentered(k: number): void {
  const c = center()
  animateTo(zoomedAt(view, c.x, c.y, clampK(k)), ANIM_MS, c)
}

/** Pan (and zoom in to a readable level) so the target sits in the middle of the free area. */
function reveal(t: Target): void {
  let y: number
  let card: Card | undefined
  if (t.kind === "edge") {
    const v = world.edgeViewById.get(t.id)
    if (!v) return
    card = v.b
    y = (v.e.toTurn === null ? undefined : card.anchors.get(v.e.toTurn)) ?? HEAD_Y
  } else {
    card = world.cards.get(t.id)
    if (!card) return
    y = t.kind === "turn" ? (card.anchors.get(t.index) ?? HEAD_Y) : Math.min(card.h / 2, 240)
  }
  const k = Math.max(view.k, Math.min(0.9, autoScaleLimit()))
  const c = center()
  animateTo({ k, x: c.x - (card.x + CARD_W / 2) * k, y: c.y - (card.y + y) * k }, 260, c)
}

// Selection: the target, plus what it lights; everything else dims.

let selected: Target | null = null
let lit: Scene["lit"] = null

function requestPendingSession(id: string): void {
  const source = client.graph
  const controller = new AbortController()
  pendingSessionRequest = { id, controller }
  pendingSessionError = null
  renderPanel()
  void client.loadSession(id, source.range, controller.signal).then((graph) => {
    if (
      controller.signal.aborted || client.graph !== source || selected?.kind === "edge" || selected?.id !== id
    ) return
    pendingSession = graph.sessions.some((session) => session.id === id) ? { id, graph } : null
    if (!pendingSession) pendingSessionError = "No session details were found in the selected range."
  }).catch((error: unknown) => {
    if (controller.signal.aborted || selected?.kind === "edge" || selected?.id !== id) return
    pendingSessionError = error instanceof Error ? error.message : String(error)
  }).finally(() => {
    if (pendingSessionRequest?.controller !== controller) return
    pendingSessionRequest = null
    renderPanel()
  })
}

function syncPendingSession(target: Target | null): void {
  const id = target && target.kind !== "edge" && world.views.get(target.id)?.pendingDetails ? target.id : null
  if (pendingSessionRequest && pendingSessionRequest.id !== id) {
    pendingSessionRequest.controller.abort()
    pendingSessionRequest = null
  }
  if (pendingSession?.id !== id) pendingSession = null
  if (id === null) pendingSessionError = null
  else if (pendingSession?.id !== id && pendingSessionRequest?.id !== id) requestPendingSession(id)
}

function select(t: Target | null): void {
  selected = t
  syncPendingSession(t)
  lit = null
  if (t) {
    const { cards, index, childrenOf } = world
    const litCards = new Set<string>()
    const litEdges = new Set<string>()
    const light = (e: { id: string; from: string; to: string }) => {
      litEdges.add(e.id)
      litCards.add(e.from).add(e.to)
    }
    if (t.kind === "session") {
      litCards.add(t.id)
      for (const e of index.bySession.get(t.id) ?? []) light(e)
      const parent = index.sessions.get(t.id)?.parentId
      if (parent) litCards.add(parent)
      for (const c of childrenOf.get(t.id) ?? []) litCards.add(c)
    } else if (t.kind === "turn") {
      litCards.add(t.id)
      for (const e of index.byTurn.get(turnKey(t.id, t.index)) ?? []) light(e)
      const card = cards.get(t.id)
      const shown = card?.rows.some((r) => r.kind === "turn" && r.view.turn.index === t.index)
      if (card && !shown && !card.expanded) expand(card, true)
    } else {
      const e = world.edgesById.get(t.id)
      if (e) light(e)
    }
    lit = { cards: litCards, edges: litEdges }
    if (live) {
      const detail = pendingSession?.id === t.id ? pendingSession.graph : world.graph
      client.prefetch(blobKeys(detail, t, true))
    }
  }
  renderPanel()
  requestDraw()
}

function go(t: Target): void {
  select(t)
  reveal(t)
}

function renderPanel(): void {
  const t = selected
  const id = t && t.kind !== "edge" ? t.id : null
  const detail = id && pendingSession?.id === id
    ? pendingSession.graph.sessions.find((session) => session.id === id)
    : undefined
  const candidate = id ? world.views.get(id)?.s : undefined
  const source = detail && candidate
    ? {
      ...detail,
      role: candidate.role,
      parentId: candidate.parentId,
      ...(candidate.account ? { account: candidate.account } : {}),
    }
    : detail
  const graph = source
    ? {
      ...world.graph,
      sessions: world.graph.sessions.map((session) => session.id === source.id ? source : session),
      edges: [
        ...new Map([...world.graph.edges, ...(pendingSession?.graph.edges ?? [])].map((edge) => [edge.id, edge]))
          .values(),
      ],
      blobs: { ...world.graph.blobs, ...(pendingSession?.graph.blobs ?? {}) },
    }
    : world.graph
  const index = source ? indexGraph(graph) : world.index
  const views = source ? new Map(world.views).set(source.id, viewSession(source)) : world.views
  const edges = source ? new Map(graph.edges.map((edge) => [edge.id, edge])) : world.edgesById
  const ctx: PanelCtx = {
    graph,
    data: client,
    index,
    views,
    edges,
    go,
    close: () => select(null),
  }
  const pending = id !== null && world.views.get(id)?.pendingDetails === true && !source
  const content = !t ? [] : t.kind === "session"
    ? pending
      ? pendingSessionPanel(ctx, t.id, {
        message: pendingSessionError ?? "Analyzing this candidate session\u2026",
        ...(pendingSessionError && { retry: () => requestPendingSession(t.id) }),
      })
      : world.views.get(t.id)?.pendingDetails
      ? detailedCandidatePanel(ctx, t.id)
      : sessionPanel(ctx, t.id)
    : t.kind === "turn"
    ? pending
      ? pendingSessionPanel(ctx, t.id, {
        message: pendingSessionError ?? "Analyzing this candidate session\u2026",
        ...(pendingSessionError && { retry: () => requestPendingSession(t.id) }),
      })
      : turnPanel(ctx, t.id, t.index)
    : edgePanel(ctx, t.id)
  panel.replaceChildren(...content)
  panel.hidden = content.length === 0
  panel.scrollTop = 0
  document.body.classList.toggle("panel-open", !panel.hidden)
}

function expand(card: Card, open: boolean): void {
  setExpanded(card, open)
  hover = null // its row may be gone; the next pointer move finds it again
  raise(world, card)
  moved(world, card, true)
  requestDraw()
}

// Pointer: drag the background to pan, drag a card to move it; a press without movement is a click.

type Gesture = {
  pid: number
  x0: number
  y0: number
  x: number
  y: number
  moved: boolean
  hit: Hit | null
  card: Card | null
}
let gesture: Gesture | null = null
const touches = new Map<number, Point>()
let pinch: { from: View; center: Point; distance: number } | null = null

function touchPair(): { center: Point; distance: number } | null {
  const contacts = touches.values()
  const a = contacts.next().value
  const b = contacts.next().value
  if (!a || !b) return null
  return {
    center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
  }
}

function startPinch(): void {
  const pair = touchPair()
  pinch = pair && { ...pair, from: { ...view } }
}

const toWorld = (cx: number, cy: number) => ({
  x: (cx - paintedView.x) / paintedView.k,
  y: (cy - paintedView.y) / paintedView.k,
})
function hitAtClient(cx: number, cy: number): Hit | null {
  const p = toWorld(cx, cy)
  return hitAt(world, p.x, p.y, 6 / paintedView.k)
}

board.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return
  if (e.pointerType === "touch" && (!gesture || touches.has(gesture.pid))) {
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (touches.size > 1) {
      board.setPointerCapture(e.pointerId)
      if (touches.size === 2) {
        if (gesture?.moved && gesture.card) moved(world, gesture.card, true)
        gesture = null
        hover = null
        anim = null
        startPinch()
        document.body.classList.add("dragging")
        requestDraw()
      }
      return
    }
  }
  if (gesture || pinch) return
  if (focus) requestDraw()
  focus = null
  const hit = hitAtClient(e.clientX, e.clientY)
  const card = hit?.kind === "card" ? hit.card : null
  gesture = { pid: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, moved: false, hit, card }
  board.setPointerCapture(e.pointerId)
  anim = null
  hideTip()
})

board.addEventListener("pointermove", (e) => {
  if (touches.has(e.pointerId)) {
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pinch) {
      const pair = touchPair()
      if (pair) {
        const k = clampK(pinch.from.k * pair.distance / pinch.distance)
        const { x, y } = pinch.center
        Object.assign(view, zoomedAt(pinch.from, x, y, k))
        view.x += pair.center.x - x
        view.y += pair.center.y - y
        requestDraw()
      }
      return
    }
  }
  const g = gesture
  if (!g || e.pointerId !== g.pid) return
  if (!g.moved) {
    if (Math.hypot(e.clientX - g.x0, e.clientY - g.y0) < 4) return
    g.moved = true
    document.body.classList.add("dragging")
    if (g.card) raise(world, g.card)
    if (hover) requestDraw()
    hover = null
  }
  const dx = e.clientX - g.x
  const dy = e.clientY - g.y
  g.x = e.clientX
  g.y = e.clientY
  if (g.card) {
    g.card.x += dx / view.k
    g.card.y += dy / view.k
    moved(world, g.card, false)
    requestDraw()
  } else {
    view.x += dx
    view.y += dy
    requestPan()
  }
})

function endGesture(e: PointerEvent): void {
  if (touches.delete(e.pointerId) && pinch) {
    startPinch()
    if (!pinch) {
      // The last finger can keep panning, even when it began on a card.
      const remaining = touches.entries().next().value
      if (remaining) {
        const [pid, { x, y }] = remaining
        gesture = { pid, x0: x, y0: y, x, y, moved: true, hit: null, card: null }
      }
    }
    return
  }
  const g = gesture
  if (!g || e.pointerId !== g.pid) return
  gesture = null
  document.body.classList.remove("dragging")
  if (g.moved && g.card) moved(world, g.card, true)
  if (!g.moved && e.type === "pointerup") {
    click(g.hit)
    if (compactLayout.matches && !panel.hidden && e.clientY > visibleBottom() - 16) {
      view.y += center().y - e.clientY
    }
  }
  requestDraw()
}
board.addEventListener("pointerup", endGesture)
board.addEventListener("pointercancel", endGesture)
board.addEventListener("lostpointercapture", endGesture)

function click(hit: Hit | null): void {
  if (hit?.kind === "card") {
    const { card } = hit
    const row = hit.row === null ? null : card.rows[hit.row]
    if (row?.kind === "more") expand(card, !card.expanded)
    else if (row?.kind === "turn") {
      select({ kind: "turn", id: card.view.s.id, index: row.view.turn.index })
    } else select({ kind: "session", id: card.view.s.id })
  } else select(hit?.kind === "edge" ? { kind: "edge", id: hit.v.e.id } : null)
}

board.addEventListener("dblclick", (e) => {
  if (!hitAtClient(e.clientX, e.clientY)) fit()
})

// Wheel: pinch (ctrlKey) follows the fingers event by event; a mouse wheel's notches ease to their scale;
// both zoom at the cursor. Two-finger trackpad scrolls pan.
let trackpadUntil = 0
board.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault()
    const now = performance.now()
    if (e.deltaX !== 0 || !Number.isInteger(e.deltaY)) trackpadUntil = now + 400
    const notch = e.deltaMode !== 0 || (now > trackpadUntil && Math.abs(e.deltaY) >= 40)
    if (e.ctrlKey && !notch) {
      anim = null
      Object.assign(view, zoomedAt(view, e.clientX, e.clientY, clampK(view.k * Math.exp(-e.deltaY * 0.01))))
    } else if (notch) {
      const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY
      const factor = Math.exp(-Math.sign(px) * Math.min(Math.abs(px), 240) * 0.0018)
      const base = anim?.to ?? view
      const pivot = { x: e.clientX, y: e.clientY }
      return animateTo(zoomedAt(base, pivot.x, pivot.y, clampK(base.k * factor)), 140, pivot)
    } else {
      anim = null
      view.x -= e.deltaX
      view.y -= e.deltaY
      hideTip()
      return requestPan()
    }
    hideTip()
    requestDraw()
  },
  { passive: false },
)

document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.defaultPrevented) return
  if (e.target instanceof HTMLInputElement) return
  if (e.key === "/") {
    e.preventDefault()
    hud.closeOverlay()
    finder.focus()
  } else if (e.target instanceof HTMLSelectElement) return
  else if (e.key === "Escape") {
    if (!hud.closeOverlay()) select(null)
  } else if (e.shiftKey && e.code === "Digit1") fit()
  else if (e.shiftKey && e.code === "Digit0") zoomCentered(1)
  else if (e.key === "f" || e.key === "F") fit()
  else if (e.key === "+" || e.key === "=") zoomCentered((anim?.to ?? view).k * 1.25)
  else if (e.key === "-" || e.key === "_") zoomCentered((anim?.to ?? view).k * 0.8)
})

for (const button of document.querySelectorAll<HTMLButtonElement>("#zoom button")) {
  button.addEventListener("click", () => {
    const z = button.dataset["zoom"]
    if (z === "fit") fit()
    else if (z === "reset") zoomCentered(1)
    else zoomCentered((anim?.to ?? view).k * (z === "in" ? 1.25 : 0.8))
  })
}

// Keyboard: the canvas takes focus. Tab moves between cards, the arrows between a card's header and rows and
// to the nearest card beside, above or below; Enter or Space acts as a click there. Each stop is announced.

type Focus = { card: Card; row: number | null } // row: index into card.rows; null is the header
let focus: Focus | null = null

const actionable = (card: Card, i: number) => {
  const row = card.rows[i]
  return row !== undefined && row.kind !== "note"
}

/** The nearest card in a direction from this one, by distance with sideways offset counted double. */
function nearest(from: Card, dx: number, dy: number): Card | null {
  const cx = from.x + CARD_W / 2
  const cy = from.y + from.h / 2
  let best: Card | null = null
  let bestD = Infinity
  for (const c of world.cards.values()) {
    if (c === from) continue
    const ex = c.x + CARD_W / 2 - cx
    const ey = c.y + c.h / 2 - cy
    const along = ex * dx + ey * dy
    if (along <= 0) continue
    const d = along + 2 * Math.abs(dx ? ey : ex)
    if (d < bestD) [best, bestD] = [c, d]
  }
  return best
}

function say(f: Focus): void {
  const { s } = f.card.view
  const row = f.row === null ? null : f.card.rows[f.row]
  announce.textContent = row?.kind === "turn"
    ? `Turn ${row.view.turn.index + 1} of ${s.title || s.id}: ${row.view.turn.prompt || "no prompt"}`
    : row?.kind === "more"
    ? `${f.card.expanded ? `Show the first ${f.card.previewTurns} turns` : `${row.hidden} more turns`}, press Enter`
    : f.card.view.pendingDetails
    ? `Candidate session ${s.title || s.id}, ${s.provider}, analyzing session details`
    : `${s.role} session ${s.title || s.id}, ${s.provider}, ${s.turns.length} turns`
}

function focusOn(f: Focus): void {
  focus = f
  say(f)
  // Keep it in the free area, at the current scale.
  const { card, row } = f
  const y0 = card.y + (row === null ? 0 : ROWS_Y + row * ROW_H)
  const y1 = row === null ? card.y + Math.min(card.h, 240) : y0 + ROW_H
  const sx0 = view.x + card.x * view.k
  const sx1 = sx0 + CARD_W * view.k
  const sy0 = view.y + y0 * view.k
  const sy1 = view.y + y1 * view.k
  if (sx0 < 0 || sx1 > visibleW() || sy0 < hudBottom() || sy1 > visibleBottom()) {
    const k = view.k
    const c = center()
    animateTo({ k, x: c.x - (card.x + CARD_W / 2) * k, y: c.y - ((y0 + y1) / 2) * k }, 220, c)
  }
  requestDraw()
}

function tabOrder(): Card[] {
  const cards = [...world.cards.values()]
  return world.order === "graph"
    ? cards.sort((a, b) => a.x - b.x || a.y - b.y)
    : cards.sort((a, b) => a.y - b.y || a.x - b.x)
}

/** Start from the card nearest the middle of the view. */
function focusCenter(): void {
  const { x, y } = center()
  const c = toWorld(x, y)
  let best: Card | null = null
  let bestD = Infinity
  for (const card of world.cards.values()) {
    const d = Math.hypot(card.x + CARD_W / 2 - c.x, card.y + Math.min(card.h, 240) / 2 - c.y)
    if (d < bestD) [best, bestD] = [card, d]
  }
  if (best) focusOn({ card: best, row: null })
}

canvas.addEventListener("focus", () => {
  if (!focus && canvas.matches(":focus-visible") && world.cards.size) focusCenter()
  requestDraw()
})
canvas.addEventListener("blur", requestDraw)

canvas.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || !world.cards.size) return
  const f = focus
  if (e.key === "Tab") {
    const order = tabOrder()
    const i = f ? order.indexOf(f.card) + (e.shiftKey ? -1 : 1) : e.shiftKey ? order.length - 1 : 0
    const card = order[i]
    if (!card) return // let focus leave the board
    e.preventDefault()
    return focusOn({ card, row: null })
  }
  if (!f) {
    if (/^Arrow|^Enter$|^ $/.test(e.key)) {
      e.preventDefault()
      focusCenter()
    }
    return
  }
  const { card, row } = f
  const rows = card.rows.map((_, i) => i).filter((i) => actionable(card, i))
  const at = row === null ? -1 : rows.indexOf(row)
  let next: Focus | null = null
  if (e.key === "ArrowDown") {
    const below = rows[at + 1]
    if (below !== undefined) next = { card, row: below }
    else next = ((c) => (c ? { card: c, row: null } : null))(nearest(card, 0, 1))
  } else if (e.key === "ArrowUp") {
    const above = rows[at - 1]
    if (above !== undefined) next = { card, row: above }
    else if (at === 0) next = { card, row: null }
    else next = ((c) => (c ? { card: c, row: null } : null))(nearest(card, 0, -1))
  } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    const c = nearest(card, e.key === "ArrowLeft" ? -1 : 1, 0)
    if (c) next = { card: c, row: null }
  } else if (e.key === "Enter" || e.key === " ") {
    e.preventDefault()
    // Opening or closing a list moves its "more" row; keep the focus on it, judged before the rows change.
    const wasMore = row !== null && card.rows[row]?.kind === "more"
    click({ kind: "card", card, row })
    const more = card.rows.findIndex((r) => r.kind === "more")
    if (wasMore && more >= 0) focus = { card, row: more }
    return focus && say(focus)
  } else return
  e.preventDefault()
  if (next) focusOn(next)
})

// Hover: the row or edge under the pointer lights up, the cursor says what a press would do, a bar names the
// stretch under the pointer, and resting on an item fetches its panel's text ahead of a click.

let hover: Hit | null = null
let prefetchTimer: ReturnType<typeof setTimeout> | undefined

const targetOf = (hit: Hit | null): Target | null => {
  if (hit?.kind === "edge") return { kind: "edge", id: hit.v.e.id }
  if (hit?.kind !== "card") return null
  const row = hit.row === null ? null : hit.card.rows[hit.row]
  const id = hit.card.view.s.id
  return row?.kind === "turn" ? { kind: "turn", id, index: row.view.turn.index } : { kind: "session", id }
}
const sameHit = (a: Hit | null, b: Hit | null) =>
  a === b ||
  (a?.kind === "card" && b?.kind === "card" && a.card === b.card && a.row === b.row) ||
  (a?.kind === "edge" && b?.kind === "edge" && a.v === b.v)

function setHover(hit: Hit | null): void {
  if (sameHit(hit, hover)) return
  hover = hit
  const row = hit?.kind === "card" && hit.row !== null ? hit.card.rows[hit.row] : null
  board.style.cursor = hit?.kind === "edge" || row?.kind === "more"
    ? "pointer"
    : hit?.kind === "card" && hit.row !== null
    ? "default"
    : ""
  clearTimeout(prefetchTimer)
  const t = targetOf(hit)
  if (live && t) prefetchTimer = setTimeout(() => client.prefetch(blobKeys(world.graph, t, false)), PREFETCH_MS)
  requestDraw()
}

let tipKey: unknown = null

function hideTip(): void {
  tip.hidden = true
  tipKey = null
}

function placeTip(e: PointerEvent): void {
  const x = e.clientX + 14 + tip.offsetWidth > innerWidth ? e.clientX - 14 - tip.offsetWidth : e.clientX + 14
  const y = e.clientY + 14 + tip.offsetHeight > innerHeight ? e.clientY - 14 - tip.offsetHeight : e.clientY + 14
  tip.style.left = `${x}px`
  tip.style.top = `${y}px`
}

/** The stretch of a stacked bar at fraction at of its total, with the whole stack listed. */
function barTip(e: PointerEvent, data: BarData, at: number): void {
  let seg = data.segs.length - 1
  let acc = 0
  for (const [i, segment] of data.segs.entries()) {
    acc += segment.tokens
    if (at * data.total <= acc) {
      seg = i
      break
    }
  }
  const key = `${seg}`
  if (tipKey !== data || tip.dataset["seg"] !== key) {
    tipKey = data
    tip.dataset["seg"] = key
    const rows = data.segs.map((x, i) => {
      const row = h("div", i === seg ? "lg on" : "lg")
      const sw = h("i", x.group === "rest" ? "sw rest" : "sw")
      sw.style.background = GROUPS[x.group].color
      const name = x.group === "earlier" || x.group === "rest"
        ? GROUPS[x.group].label
        : x.kinds.map(([k]) => k).join(", ")
      row.append(sw, h("span", "l", name), h("span", "t", fmtEst(x.tokens)))
      return row
    })
    const foot = data.measured
      ? `peak ${fmtEst(data.peak, true)} measured`
      : `${fmtEst(data.peak)} estimated, no usage recorded`
    tip.replaceChildren(...rows, h("div", "foot", foot))
    tip.hidden = false
  }
  placeTip(e)
}

document.addEventListener("pointermove", (e) => {
  if (gesture || pinch || e.pointerType === "touch") return
  const target = e.target as Element
  if (target !== canvas) {
    setHover(null)
    const host = target.closest?.(".cbar")
    const data = host ? bars.get(host) : undefined
    if (!host || !data) return hideTip()
    const rect = host.getBoundingClientRect()
    return barTip(e, data, (e.clientX - rect.left) / Math.max(1, rect.width))
  }
  const hit = hitAtClient(e.clientX, e.clientY)
  setHover(hit)
  if (hit?.kind === "edge") {
    if (tipKey !== hit.v) {
      tipKey = hit.v
      const kind = h("span", "ek", hit.v.e.kind)
      kind.style.color = edgeStyle(hit.v.e.kind).color
      const line = h("div", "edge-tip")
      line.append(kind, h("span", "l", hit.v.e.subject))
      tip.replaceChildren(line)
      tip.hidden = false
    }
    return placeTip(e)
  }
  const row = hit?.kind === "card" && hit.row !== null ? hit.card.rows[hit.row] : null
  if (hit?.kind !== "card" || row?.kind !== "turn") return hideTip()
  const t = row.view
  const g = BAR[levelOf(paintedView.k, compactLayout.matches)]
  const x = toWorld(e.clientX, e.clientY).x - hit.card.x - g.x
  if (x < 0 || x > g.w) return hideTip()
  barTip(e, t, x / ((t.total / hit.card.view.maxTotal) * g.w))
})

board.addEventListener("pointerleave", () => {
  if (!gesture) setHover(null)
})

compactLayout.addEventListener("change", () => {
  rebuild()
  fit(false)
})

rebuild()
fit(false)
if (preview && !refreshPeriod) focusLatestCandidate()
cancelAnimationFrame(raf)
frame(performance.now())
document.body.dataset["ready"] = performance.now().toFixed(0)
if (preview) void load(refreshPeriod ?? period, true)
else document.body.dataset["complete"] = "1"

// Card placement from measured sizes. Pure: sessions, edges and sizes in, top-left corners out.

export type Box = { id: string; startedAt: string; parentId: string | null; w: number; h: number }
export type Link = { from: string; to: string; fromTurn: number | null; at: string }
/** Y offset of a turn row inside its card, or null when that row is not shown. */
export type RowOffset = (id: string, turn: number | null) => number | null
export type Point = { x: number; y: number }
export type NodeOrder = "graph" | "oldest" | "newest"

const GAP_X = 140 // room for edge curves between columns
const GAP_Y = 28
const GAP_COMPONENT = 96
const TIME_GAP = 120
export const TIME_LABEL_HEIGHT = 22
export const compactTimeline = (scale: number): boolean => scale * TIME_GAP < TIME_LABEL_HEIGHT

const gridArea = (boxes: Box[], colW: number) => boxes.reduce((n, b) => n + colW * (b.h + GAP_Y), 0)

function placeGrid(out: Map<string, Point>, boxes: Box[], lanes: number, colW: number, y: number, gap = GAP_Y): void {
  for (let i = 0; i < boxes.length; i += lanes) {
    const row = boxes.slice(i, i + lanes)
    row.forEach((b, j) => out.set(b.id, { x: j * colW, y }))
    y += Math.max(...row.map((b) => b.h)) + gap
  }
}

/**
 * Connected sessions form a left-to-right tree (depth = column), each child level with the parent row that
 * spawned it. Components are packed into lanes earliest first, lowest free spot wins; sessions with no
 * edges follow in a time-ordered grid. Chronological modes put every session in that grid.
 */
export function layout(
  boxes: Box[],
  links: Link[],
  rowOffset: RowOffset,
  aspect: number,
  mode: NodeOrder = "graph",
): Map<string, Point> {
  const out = new Map<string, Point>()
  if (!boxes.length) return out
  const colW = Math.max(...boxes.map((b) => b.w)) + GAP_X
  const direction = mode === "newest" ? -1 : 1
  const order = [...boxes].sort((a, b) => direction * a.startedAt.localeCompare(b.startedAt))
  if (mode !== "graph") {
    const lanes = Math.max(Math.round(Math.sqrt(gridArea(order, colW) * aspect) / colW), 1)
    placeGrid(out, order, lanes, colW, 0, TIME_GAP)
    return out
  }

  const byId = new Map(boxes.map((b) => [b.id, b]))
  const rank = new Map(order.map((b, i) => [b.id, i]))
  const valid = links.filter((l) => l.from !== l.to && byId.has(l.from) && byId.has(l.to))

  const root = new Map<string, string>()
  const find = (id: string): string => {
    let r = id
    while (root.get(r) !== r) r = root.get(r) ?? r
    root.set(id, r)
    return r
  }
  for (const b of boxes) root.set(b.id, b.id)
  const linked = new Set<string>()
  const join = (a: string, b: string) => {
    linked.add(a).add(b)
    root.set(find(a), find(b))
  }
  for (const l of valid) join(l.from, l.to)
  for (const b of boxes) if (b.parentId && b.parentId !== b.id && byId.has(b.parentId)) join(b.id, b.parentId)

  // Tree parent: the recorded parent, else the earliest earlier session that sent this one something.
  valid.sort((a, b) => a.at.localeCompare(b.at))
  const firstIn = new Map<string, Link>()
  for (const l of valid) {
    if (!firstIn.has(l.to) && (rank.get(l.from) ?? 0) < (rank.get(l.to) ?? 0)) firstIn.set(l.to, l)
  }
  const treeParent = new Map<string, string>()
  for (const b of order) {
    const p = b.parentId && byId.has(b.parentId) && b.parentId !== b.id ? b.parentId : firstIn.get(b.id)?.from
    if (!p) continue
    let up: string | undefined = p
    const seen = new Set([b.id])
    while (up && !seen.has(up)) {
      seen.add(up)
      up = treeParent.get(up)
    }
    if (!up) treeParent.set(b.id, p) // no cycle back to b
  }
  // The earliest link from the chosen parent anchors the child, even when that link has no turn.
  const spawnTurns = new Map<string, number | null>()
  for (const link of valid) {
    if (treeParent.get(link.to) === link.from && !spawnTurns.has(link.to)) {
      spawnTurns.set(link.to, link.fromTurn)
    }
  }
  const children = new Map<string, string[]>()
  const add = (map: Map<string, string[]>, key: string, id: string) => {
    const list = map.get(key)
    if (list) list.push(id)
    else map.set(key, [id])
  }
  for (const b of order) {
    const p = treeParent.get(b.id)
    if (p) add(children, p, b.id)
  }

  type Component = { ids: string[]; first: number; cols: number; h: number; local: Map<string, Point> }
  const components = new Map<string, string[]>()
  for (const b of order) if (linked.has(b.id)) add(components, find(b.id), b.id)

  const placed: Component[] = [...components.values()].map((ids) => {
    const local = new Map<string, Point>()
    const cursor: number[] = []
    let cols = 1
    const place = (id: string, depth: number, want: number) => {
      const y = Math.max(want, cursor[depth] ?? 0)
      local.set(id, { x: depth * colW, y })
      cursor[depth] = y + (byId.get(id)?.h ?? 0) + GAP_Y
      cols = Math.max(cols, depth + 1)
      const kids = (children.get(id) ?? []).map((c) => ({ c, off: rowOffset(id, spawnTurns.get(c) ?? null) ?? 0 }))
      kids.sort((a, b) => a.off - b.off || (rank.get(a.c) ?? 0) - (rank.get(b.c) ?? 0))
      for (const { c, off } of kids) place(c, depth + 1, y + off)
    }
    for (const id of ids) if (!treeParent.has(id)) place(id, 0, Math.max(0, ...cursor))
    const [first] = ids
    return { ids, first: first === undefined ? 0 : rank.get(first) ?? 0, cols, h: Math.max(...cursor) - GAP_Y, local }
  })
  placed.sort((a, b) => a.first - b.first)

  const loose = order.filter((b) => !linked.has(b.id))
  const area = placed.reduce((n, c) => n + c.cols * colW * (c.h + GAP_COMPONENT), 0) +
    gridArea(loose, colW)
  const widest = placed.reduce((n, c) => Math.max(n, c.cols), 1)
  const lanes = Math.max(widest, Math.round(Math.sqrt(area * aspect) / colW), 1)

  const sky = new Array<number>(lanes).fill(0)
  for (const c of placed) {
    let best = 0
    let bestY = Infinity
    for (let i = 0; i + c.cols <= lanes; i++) {
      const y = Math.max(...sky.slice(i, i + c.cols))
      if (y < bestY) [best, bestY] = [i, y]
    }
    for (const [id, p] of c.local) out.set(id, { x: best * colW + p.x, y: bestY + p.y })
    for (let i = best; i < best + c.cols; i++) sky[i] = bestY + c.h + GAP_COMPONENT
  }

  placeGrid(out, loose, lanes, colW, placed.length ? Math.max(...sky) : 0)
  return out
}

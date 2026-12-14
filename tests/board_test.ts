// The board's data rules, through the functions the canvas draws from: no DOM needed.
import { assert } from "@std/assert"
import { describe, test } from "@std/testing/bdd"
import { expect } from "@std/expect"
import {
  carryAfter,
  type ContextPart,
  type Edge,
  type Graph,
  type Session,
  type Turn,
  type Usage,
} from "../src/lib/contract.ts"
import { byPeriod, keepTarget } from "../src/board/filter.ts"
import { viewSession } from "../src/board/model.ts"
import { layout } from "../src/board/layout.ts"
import { searchNodes } from "../src/board/search.ts"
import { overlaps } from "../src/board/grid.ts"
import { arrange, boxOf, buildWorld, hitAt, moved, raise } from "../src/board/world.ts"
import { type Card, ROW_H, setExpanded } from "../src/board/cards.ts"
import { type Curve, distance, type EdgeView, slice, visiblePart } from "../src/board/edges.ts"
import { makeGraph } from "./fixtures/synthetic-graph.ts"

const T0 = Date.parse("2026-12-10T00:00:00.000Z")
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const usage = (peak: number, window: Usage["window"], after = peak): Usage => ({
  requests: 1,
  peak,
  input: 10,
  cacheRead: peak - 10,
  cacheWrite: 0,
  output: 50,
  window,
  after,
})
const turn = (
  index: number,
  min: number,
  { usage: u = null, added = [], from = null }: Partial<Pick<Turn, "usage" | "added" | "from">> = {},
): Turn => ({
  index,
  startedAt: at(min),
  endedAt: at(min + 1),
  prompt: `prompt ${index}`,
  from,
  reply: "",
  tools: [],
  usage: u,
  added,
})
const session = (id: string, turns: [Turn, ...Turn[]], extra: Partial<Session> = {}): Session => ({
  id,
  provider: "claude",
  role: "chat",
  title: id,
  subtitle: null,
  avatar: null,
  cwd: null,
  model: "claude-opus-4-7",
  startedAt: turns[0].startedAt,
  endedAt: turns.at(-1)?.endedAt ?? turns[0].endedAt,
  parentId: null,
  nativeId: null,
  source: null,
  turnsBefore: 0,
  carriedIn: 0,
  base: [{ kind: "system", label: "system", tokens: 1000, blob: null }],
  turns,
  ...extra,
})
const graph = (sessions: Session[], edges: Edge[] = []): Graph => ({
  version: 1,
  range: { from: at(0), to: at(600) },
  generatedAt: at(600),
  sessions,
  edges,
  blobs: {},
  images: {},
  warnings: [],
})
const prompt = (tokens: number): ContextPart[] => [{ kind: "prompt", label: "prompt", tokens, blob: null }]

describe("child card placement", () => {
  test("aligns with the recorded parent's earliest link and keeps input order for tied times", () => {
    const boxes = ["parent", "sender", "child"].map((id, i) => ({
      id,
      startedAt: at(i),
      parentId: id === "child" ? "parent" : null,
      w: 100,
      h: 100,
    }))
    for (const firstTurn of [0, null]) {
      const positions = layout(
        boxes,
        [
          { from: "sender", to: "child", fromTurn: 1, at: at(0) },
          { from: "parent", to: "child", fromTurn: 4, at: at(2) },
          { from: "parent", to: "child", fromTurn: firstTurn, at: at(1) },
          { from: "parent", to: "child", fromTurn: 3, at: at(1) },
        ],
        (_, turn) => turn === null ? null : 10 + turn * 20,
        1,
      )
      const parent = positions.get("parent")
      const child = positions.get("child")
      assert(parent && child)
      expect(child.y - parent.y).toBe(firstTurn === null ? 0 : 10)
    }
  })
})

test("card previews keep all turns accessible after expanding and collapsing", () => {
  const g = graph([session("a", [turn(0, 0), ...Array.from({ length: 31 }, (_, i) => turn(i + 1, i + 1))])])
  for (const compact of [true, false]) {
    const limit = compact ? 5 : 30
    const card = buildWorld(g, 1, compact).cards.get("a")
    assert(card)
    const preview = card.rows
    expect(preview.filter((r) => r.kind === "turn")).toHaveLength(limit)
    expect(preview.at(-1)).toEqual({ kind: "more", hidden: 32 - limit })
    expect(card.anchors.has(limit)).toBe(false)
    setExpanded(card, true)
    expect(card.rows.filter((r) => r.kind === "turn")).toHaveLength(32)
    expect(card.anchors.has(31)).toBe(true)
    setExpanded(card, false)
    expect(card.rows).toEqual(preview)
    expect(card.anchors.has(31)).toBe(false)
  }
})

test("candidate cards stay distinct from measured sessions until their details arrive", () => {
  const candidate = session("candidate", [turn(0, 0)], { pendingDetails: true, turns: [], base: [] })
  const view = viewSession(candidate)
  expect(view.pendingDetails).toBe(true)
  expect(view.turns).toHaveLength(0)
  const card = buildWorld(graph([candidate]), 1).cards.get(candidate.id)
  assert(card)
  expect(card.rows).toEqual([])
})

describe("board search", () => {
  const ask = (index: number, prompt: string) => ({ ...turn(index, index), prompt })
  const sessions = [
    session("first-[\u691c\u7d22]", [ask(7, "\u{1f9ea} a[\u691c\u7d22] A[\u691c\u7d22]"), ask(8, "A\u691c")], {
      title: "\u{1f9ea} A[\u691c\u7d22] a[\u691c\u7d22]",
      subtitle: "a[\u691c\u7d22]",
    }),
    session("second", [ask(12, "A[\u691c\u7d22]"), ask(13, "a[\u691c\u7d22]")], {
      subtitle: "\u307b\u304b A[\u691c\u7d22]",
    }),
    session("third-a[\u691c\u7d22]", [turn(0, 0)], { title: "Third session" }),
  ]

  test("matches literal text ignoring case and returns original offsets in result order", () => {
    expect(searchNodes(sessions, "  a[\u691c\u7d22]  ")).toEqual([
      {
        target: { kind: "session", id: "first-[\u691c\u7d22]" },
        text: "\u{1f9ea} A[\u691c\u7d22] a[\u691c\u7d22]",
        start: 3,
        end: 8,
      },
      { target: { kind: "session", id: "second" }, text: "\u307b\u304b A[\u691c\u7d22]", start: 3, end: 8 },
      { target: { kind: "session", id: "third-a[\u691c\u7d22]" }, text: "third-a[\u691c\u7d22]", start: 6, end: 11 },
      {
        target: { kind: "turn", id: "first-[\u691c\u7d22]", index: 7 },
        text: "\u{1f9ea} a[\u691c\u7d22] A[\u691c\u7d22]",
        start: 3,
        end: 8,
      },
      { target: { kind: "turn", id: "second", index: 12 }, text: "A[\u691c\u7d22]", start: 0, end: 5 },
      { target: { kind: "turn", id: "second", index: 13 }, text: "a[\u691c\u7d22]", start: 0, end: 5 },
    ])
  })

  test("returns no hits for empty, whitespace or unmatched queries", () => {
    expect(searchNodes(sessions, "")).toEqual([])
    expect(searchNodes(sessions, " \t\n\u3000")).toEqual([])
    expect(searchNodes(sessions, ".*")).toEqual([])
  })
})

describe("card peak", () => {
  test("shows the window of the turn that peaked, not of the first measured turn", () => {
    const s = session("a", [
      turn(0, 0, { usage: usage(5000, 200_000) }),
      turn(1, 5, { usage: usage(90_000, 1_000_000) }),
      turn(2, 10, { usage: usage(20_000, 200_000) }),
    ])
    const v = viewSession(s)
    expect(v.peak).toBe(90_000)
    expect(v.window).toBe(1_000_000)
  })

  test("leaves the window out when the peak turn recorded none", () => {
    const v = viewSession(
      session("a", [turn(0, 0, { usage: usage(5000, 200_000) }), turn(1, 5, { usage: usage(9000, null) })]),
    )
    expect(v.window).toBeNull()
  })
})

describe("period cut", () => {
  test("turns kept after cutting the front show the same context as in the whole range", () => {
    // Unmeasured turns in front carry their additions; a measured one resets to what it left.
    const s = session(
      "a",
      [
        turn(0, 0, { added: prompt(400) }),
        turn(1, 10, { usage: usage(3000, 200_000, 3200), added: prompt(300) }),
        turn(2, 20, { added: prompt(700) }),
        turn(3, 30, { added: prompt(250) }),
        turn(4, 40, { usage: usage(6000, 200_000), added: prompt(100) }),
      ],
      { carriedIn: 150 },
    )
    const whole = graph([s])
    const cut = byPeriod(whole, { from: at(25), to: at(600) })
    const [kept] = cut.sessions
    assert(kept, "The requested period must keep the session")
    expect(kept.turns.map((t) => t.index)).toEqual([3, 4])
    expect(kept.turnsBefore).toBe(3)
    expect(kept.carriedIn).toBe(s.turns.slice(0, 3).reduce((c, t) => carryAfter(c, 1000, t), 150))
    const before = viewSession(s).turns.slice(3)
    const after = viewSession(kept).turns
    expect(after.map((t) => t.segs)).toEqual(before.map((t) => t.segs))
    expect(after.map((t) => t.total)).toEqual(before.map((t) => t.total))
  })

  test("holds on the synthetic fixture for every session the cut shortens", () => {
    const g = makeGraph({ sessions: 30, seed: 5 })
    const mid = new Date((Date.parse(g.range.from) + Date.parse(g.range.to)) / 2).toISOString()
    const cut = byPeriod(g, { from: mid, to: g.range.to })
    let checked = 0
    for (const s of cut.sessions) {
      const full = g.sessions.find((x) => x.id === s.id)
      assert(full, `Session ${s.id} must exist before the cut`)
      if (full.turns.length === s.turns.length) continue
      const [first] = s.turns
      assert(first, "The shortened session must have a turn")
      const offset = full.turns.findIndex((t) => t.index === first.index)
      const want = viewSession(full).turns.slice(offset, offset + s.turns.length)
      expect(viewSession(s).turns.map((t) => t.segs)).toEqual(want.map((t) => t.segs))
      checked++
    }
    expect(checked).toBeGreaterThan(0)
  })
})

describe("selection across a rebuild", () => {
  const g = graph(
    [session("a", [turn(4, 0), turn(5, 10)])],
    [{ id: "e1", kind: "status", from: "a", to: "a", fromTurn: 4, toTurn: 5, at: at(5), subject: "s", blob: null }],
  )
  test("keeps a turn that is still there", () => {
    expect(keepTarget({ kind: "turn", id: "a", index: 5 }, g)).toEqual({ kind: "turn", id: "a", index: 5 })
  })
  test("falls back to the session when the turn was cut", () => {
    expect(keepTarget({ kind: "turn", id: "a", index: 2 }, g)).toEqual({ kind: "session", id: "a" })
  })
  test("clears when the session or edge is gone", () => {
    expect(keepTarget({ kind: "turn", id: "b", index: 0 }, g)).toBeNull()
    expect(keepTarget({ kind: "edge", id: "e9" }, g)).toBeNull()
    expect(keepTarget({ kind: "edge", id: "e1" }, g)).toEqual({ kind: "edge", id: "e1" })
  })
})

describe("board geometry", () => {
  // A parent dispatches to a child at its T2 and gets the result back at the same row: one pair of rows, both ways.
  const parent = session("p", [turn(0, 0), turn(1, 5), turn(2, 10)])
  const child = session("c", [turn(0, 6, { from: "p" })], { parentId: "p", role: "subagent" })
  const edges: Edge[] = [
    { id: "go", kind: "subagent", from: "p", to: "c", fromTurn: 1, toTurn: 0, at: at(6), subject: "go", blob: null },
    {
      id: "back",
      kind: "subagent_done",
      from: "c",
      to: "p",
      fromTurn: 0,
      toTurn: 1,
      at: at(7),
      subject: "back",
      blob: null,
    },
  ]
  const world = buildWorld(graph([parent, child], edges), 16 / 9)
  const p = world.cards.get("p")
  const c = world.cards.get("c")
  assert(p && c, "Both sessions must have cards")
  const rowCentre = (card: Card, i: number) => {
    const view = card.view.turns[i]
    assert(view, "The card must contain the turn")
    const anchor = card.anchors.get(view.turn.index)
    assert(anchor !== undefined, `Card ${card.view.s.id} must have an anchor for row ${i}`)
    return card.y + anchor
  }

  test("lays out connected and loose cards in start-time order with stable ties and row wrapping", () => {
    const early = session("early", [turn(0, -1)])
    const tied = session("tied", [turn(0, 6)])
    const g = graph([parent, child, early, tied], edges)
    for (
      const [mode, ids] of [
        ["oldest", ["early", "p", "c", "tied"]],
        ["newest", ["c", "tied", "p", "early"]],
      ] as const
    ) {
      const w = buildWorld(g, 5, false, mode)
      const cards = [...w.cards.values()].sort((a, b) => a.y - b.y || a.x - b.x)
      expect(cards.map((card) => card.view.s.id)).toEqual(ids)
      assert(cards[0] && cards[1] && cards[2])
      expect(cards[0].y).toBe(cards[1].y)
      expect(cards[2].x).toBe(cards[0].x)
      expect(cards[2].y).toBeGreaterThan(cards[0].y)
      for (const [i, card] of cards.entries()) {
        expect(cards.slice(i + 1).some((other) => overlaps(boxOf(card), boxOf(other)))).toBe(false)
        expect(hitAt(w, card.x + 100, card.y + 10, 6)).toEqual({ kind: "card", card, row: null })
      }
    }
  })

  test("updates card and edge hits when rearranged and restores graph placement", () => {
    const aspect = 5
    assert(edges[0])
    const w = buildWorld(graph([parent, child], [edges[0]]), aspect)
    const p = w.cards.get("p")
    const c = w.cards.get("c")
    const edge = w.edgeViewById.get("go")
    assert(p && c && edge)
    const graphPositions = [boxOf(p), boxOf(c)]
    setExpanded(p, true)
    for (const card of [p, c]) {
      raise(w, card)
      card.x -= 5000
      card.y -= 5000
      moved(w, card, true)
    }
    const oldX = p.x
    const oldY = p.y
    const midpoint = (curve: Curve): [number, number] => [
      (curve[0] + 3 * curve[2] + 3 * curve[4] + curve[6]) / 8,
      (curve[1] + 3 * curve[3] + 3 * curve[5] + curve[7]) / 8,
    ]
    const oldEdgePoint = midpoint(edge.p)
    expect(hitAt(w, ...oldEdgePoint, 3)).toEqual({ kind: "edge", v: edge })

    arrange(w, aspect, "newest")
    expect(w.cards.get("p")).toBe(p)
    expect(p.expanded).toBe(true)
    expect(c.y).toBeLessThan(p.y)
    expect(hitAt(w, oldX + 100, oldY + 10, 6)).toBeNull()
    expect(hitAt(w, ...oldEdgePoint, 3)).toBeNull()
    expect(hitAt(w, p.x + 100, p.y + 10, 6)).toEqual({ kind: "card", card: p, row: null })
    expect(hitAt(w, ...midpoint(edge.p), 3)).toEqual({ kind: "edge", v: edge })

    arrange(w, aspect, "graph")
    expect([boxOf(p), boxOf(c)]).toEqual(graphPositions)
    expect(hitAt(w, ...midpoint(edge.p), 3)).toEqual({ kind: "edge", v: edge })
  })

  test("a point on a turn row hits that row; the header hits the card", () => {
    const hit = hitAt(world, p.x + 100, rowCentre(p, 2), 6)
    assert(hit?.kind === "card" && hit.row !== null, "The point must hit a card row")
    const row = p.rows[hit.row]
    assert(row?.kind === "turn")
    expect(row.view.turn.index).toBe(2)
    expect(hitAt(world, p.x + 100, p.y + 10, 6)).toEqual({ kind: "card", card: p, row: null })
    expect(hitAt(world, p.x - 500, p.y - 500, 6)).toBeNull()
  })

  test("a card dragged to a new place is hit there before it is filed again", () => {
    const fresh = buildWorld(graph([parent, child], edges), 16 / 9)
    const card = fresh.cards.get("c")
    assert(card, "The child session must have a card")
    raise(fresh, card)
    const [x, y] = [card.x - 5000, card.y - 5000]
    Object.assign(card, { x, y })
    moved(fresh, card, false) // mid-drag: the grid still holds the old box
    expect(hitAt(fresh, x + 50, y + 10, 6)).toEqual({ kind: "card", card, row: null })
  })

  test("rows are evenly spaced and the card is as tall as its rows", () => {
    expect(rowCentre(p, 1) - rowCentre(p, 0)).toBe(ROW_H)
    expect(p.h - (rowCentre(p, 2) - p.y)).toBeGreaterThan(ROW_H / 2)
  })

  test("edges joining the same two rows both ways run apart, each ending on its rows", () => {
    const go = world.edgeViewById.get("go")
    const back = world.edgeViewById.get("back")
    assert(go && back, "Both edges must have views")
    const [gy0, gy1, by0, by1] = [go.p[1], go.p[7], back.p[1], back.p[7]]
    expect(Math.abs(gy0 - by1)).toBeGreaterThanOrEqual(4) // both touch p's T2 row, apart
    expect(Math.abs(gy1 - by0)).toBeGreaterThanOrEqual(4) // both touch c's T1 row, apart
    for (
      const [y, card, i] of [
        [gy0, p, 1],
        [by1, p, 1],
        [gy1, c, 0],
        [by0, c, 0],
      ] satisfies [number, Card, number][]
    ) {
      expect(Math.abs(y - rowCentre(card, i))).toBeLessThan(ROW_H / 2)
    }
    // Each is the nearest edge at its own midpoint, so both can be clicked.
    const mid = (
      v: EdgeView,
    ): [number, number] => [
      (v.p[0] + 3 * v.p[2] + 3 * v.p[4] + v.p[6]) / 8,
      (v.p[1] + 3 * v.p[3] + 3 * v.p[5] + v.p[7]) / 8,
    ]
    expect(hitAt(world, ...mid(go), 3)).toEqual({ kind: "edge", v: go })
    expect(hitAt(world, ...mid(back), 3)).toEqual({ kind: "edge", v: back })
  })
})

describe("long dashed edges", () => {
  // A curve far taller than the screen, crossing it once.
  const q: Curve = [100, -50_000, 400, -50_000, -200, 50_000, 300, 50_000]
  const screen = { x0: 0, y0: 0, x1: 1440, y1: 900 }
  const length = (c: Curve, steps = 20_000) => {
    let n = 0
    for (let i = 1; i <= steps; i++) {
      const p = point(c, (i - 1) / steps)
      const r = point(c, i / steps)
      n += Math.hypot(r[0] - p[0], r[1] - p[1])
    }
    return n
  }
  const point = (c: Curve, t: number): [number, number] => {
    const u = 1 - t
    const [w0, w1, w2, w3] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
    return [
      w0 * c[0] + w1 * c[2] + w2 * c[4] + w3 * c[6],
      w0 * c[1] + w1 * c[3] + w2 * c[5] + w3 * c[7],
    ]
  }

  test("are cut to the part on screen, starting a whole number of dash periods along the curve", () => {
    const part = visiblePart(q, screen, 8)
    assert(part, "The curve must cross the screen")
    expect(length(part)).toBeLessThan(length(q) / 20)
    // The cut starts on the curve, at a multiple of the period from its start.
    let best = Infinity
    let at = 0
    for (let i = 0; i <= 20_000; i++) {
      const p = point(q, i / 20_000)
      const d = Math.hypot(p[0] - part[0], p[1] - part[1])
      if (d < best) [best, at] = [d, i / 20_000]
    }
    const coarse = at
    for (let i = -1000; i <= 1000; i++) {
      const t = coarse + i / 20_000_000
      const p = point(q, t)
      const d = Math.hypot(p[0] - part[0], p[1] - part[1])
      if (d < best) [best, at] = [d, t]
    }
    expect(best).toBeLessThan(0.5)
    const before = length(slice(q, 0, at))
    const off = before % 8
    expect(Math.min(off, 8 - off)).toBeLessThan(1)
    // And it reaches past the bottom of the screen.
    expect(part[7]).toBeGreaterThan(900)
  })

  test("are left out when no part is on screen", () => {
    expect(visiblePart([5000, 0, 6000, 0, 7000, 900, 8000, 900], screen, 8)).toBeNull()
  })

  test("keep a short tail that ends on screen, whatever the curve's length", () => {
    // 6015 units long: a fractional sample count used to stop short of t = 1 and drop this tail.
    expect(
      visiblePart([-6000, 100, -2992.5, 100, -2992.5, 100, 15, 100], { x0: 0, y0: 0, x1: 1000, y1: 1000 }, 8),
    ).not.toBeNull()
  })

  test("are picked anywhere along a long bend, within a unit of the drawn curve", () => {
    const v = { p: [560, 100, 816, 100, 818, 20100, 562, 20100] } satisfies Pick<EdgeView, "p">
    for (const t of [1 / 48, 0.1, 0.5, 0.93]) expect(distance(v, ...point(v.p, t))).toBeLessThan(1)
  })
})

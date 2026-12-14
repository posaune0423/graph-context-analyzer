import { byId, h } from "./dom.ts"
import { fmtDayClock } from "./model.ts"
import type { Target } from "./panel.ts"
import { type SearchHit, searchNodes } from "./search.ts"
import type { World } from "./world.ts"

const PAGE = 6
type Results = { items: SearchHit[]; matches: Map<string, Set<number>> }

function snippet({ text, start, end }: SearchHit): HTMLSpanElement {
  const line = h("span")
  const from = start <= 24 ? 0 : Math.max(start - 16, text.lastIndexOf(" ", start - 8) + 1)
  line.append(from ? "\u2026" : "", text.slice(from, start), h("mark", null, text.slice(start, end)), text.slice(end))
  return line
}

type Finder = {
  close(): void
  focus(): void
  refresh(): void
  readonly matches: Results["matches"] | null
  readonly active: SearchHit["target"] | undefined
}

export function createFinder(current: () => World, go: (target: Target) => void, redraw: () => void): Finder {
  const root = byId("finder")
  const input = byId<HTMLInputElement>("node-search")
  const popup = byId("finder-popup")
  const nodes = byId("node-list")
  const count = byId("finder-count")
  const prev = byId<HTMLButtonElement>("finder-prev")
  const next = byId<HTMLButtonElement>("finder-next")
  let results: Results | null = null
  let active = 0

  function close(): void {
    if (!results) return
    redraw()
    results = null
    popup.hidden = true
    input.setAttribute("aria-expanded", "false")
    input.removeAttribute("aria-activedescendant")
    nodes.replaceChildren()
  }

  function choose(target: Target): void {
    close()
    input.blur()
    go(target)
  }

  const title = (id: string) => current().index.sessions.get(id)?.title || id

  function nodeRow(hit: SearchHit, i: number): HTMLDivElement {
    const { target } = hit
    const row = h("div", "finder-row")
    row.id = `match-${i}`
    row.setAttribute("role", "option")
    row.setAttribute("aria-selected", String(i === active))
    const session = current().index.sessions.get(target.id)
    if (!session) throw new Error("Missing search result session")
    const detail = target.kind === "turn"
      ? `T${target.index + 1} \u00b7 ${title(target.id)}`
      : `Session \u00b7 ${session.provider} \u00b7 ${fmtDayClock(session.startedAt)}`
    row.append(snippet(hit), h("small", null, detail))
    row.addEventListener("pointerenter", (e) => {
      if (e.pointerType === "mouse" && i !== active) activate(i)
    })
    row.addEventListener("click", () => choose(target))
    return row
  }

  function render(): void {
    if (!results) return
    const n = results.items.length
    const start = active - active % PAGE
    const end = Math.min(start + PAGE, n)
    popup.hidden = false
    input.setAttribute("aria-expanded", "true")
    prev.disabled = start === 0
    next.disabled = end === n
    count.textContent = !n ? "No matches" : n === 1 ? "1 match" : `${start + 1}\u2013${end} of ${n} matches`
    nodes.replaceChildren(...results.items.slice(start, end).map((hit, i) => nodeRow(hit, start + i)))
    nodes.scrollTop = 0
    if (n) input.setAttribute("aria-activedescendant", `match-${active}`)
    else input.removeAttribute("aria-activedescendant")
    redraw()
  }

  function activate(index: number): void {
    const previous = active
    active = index
    if (Math.floor(previous / PAGE) !== Math.floor(active / PAGE)) return render()
    nodes.children[previous % PAGE]?.setAttribute("aria-selected", "false")
    const row = nodes.children[active % PAGE]
    if (!row) return
    row.setAttribute("aria-selected", "true")
    input.setAttribute("aria-activedescendant", row.id)
    redraw()
  }

  function search(): void {
    if (!input.value.trim()) return close()
    const items = searchNodes(current().graph.sessions, input.value)
    const matches = new Map<string, Set<number>>()
    for (const { target } of items) {
      let turns = matches.get(target.id)
      if (!turns) matches.set(target.id, turns = new Set())
      if (target.kind === "turn") turns.add(target.index)
    }
    results = { items, matches }
    active = 0
    render()
  }

  function page(step: number): void {
    active = active - active % PAGE + step * PAGE
    render()
    input.focus()
  }

  prev.addEventListener("click", () => page(-1))
  next.addEventListener("click", () => page(1))
  input.addEventListener("focus", () => {
    if (!results) search()
  })
  input.addEventListener("input", search)
  root.addEventListener("keydown", (e) => {
    if (e.isComposing || e.target instanceof HTMLSelectElement) return
    if (e.key === "Escape") {
      e.preventDefault()
      input.value = ""
      input.blur()
      close()
    } else if (e.target === input && results?.items.length) {
      const { items } = results
      if (e.key === "Enter") {
        e.preventDefault()
        const item = items[active]
        if (item) choose(item.target)
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        activate((active + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length)
        nodes.children[active % PAGE]?.scrollIntoView({ block: "nearest" })
      }
    }
  })
  document.addEventListener("pointerdown", (e) => {
    if (results && e.target instanceof Node && !root.contains(e.target)) close()
  }, true)
  root.addEventListener("focusout", (e) => {
    if (e.relatedTarget instanceof Node && !root.contains(e.relatedTarget)) close()
  })

  return {
    close,
    refresh: () => {
      if (results) search()
    },
    focus: () => {
      input.focus()
      input.select()
    },
    get matches() {
      return results?.matches ?? null
    },
    get active() {
      return results?.items[active]?.target
    },
  }
}

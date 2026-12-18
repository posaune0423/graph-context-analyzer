import type { Session } from "../lib/contract.ts"
import type { Target } from "./panel.ts"

export type SearchHit = { target: Exclude<Target, { kind: "edge" }>; text: string; start: number; end: number }

export function searchNodes(sessions: readonly Session[], query: string): SearchHit[] {
  const literal = query.trim()
  if (!literal) return []
  const pattern = new RegExp(literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu")
  const match = (text: string) => {
    const found = pattern.exec(text)
    return found ? { text, start: found.index, end: found.index + found[0].length } : null
  }
  const sessionHits: SearchHit[] = []
  const turnHits: SearchHit[] = []
  for (const s of sessions) {
    const name = match(s.title) ?? match(s.subtitle ?? "") ?? match(s.id)
    if (name) sessionHits.push({ target: { kind: "session", id: s.id }, ...name })
    for (const turn of s.turns) {
      const prompt = match(turn.prompt)
      if (prompt) turnHits.push({ target: { kind: "turn", id: s.id, index: turn.index }, ...prompt })
    }
  }
  return sessionHits.concat(turnHits)
}

import type { Graph, Session, Turn } from "../../src/lib/contract.ts"

const iso = (ms: number) => new Date(Date.UTC(2026, 11, 1) + ms).toISOString()

export function boardLoadGraph(count: number): Graph {
  const sessions = Array.from({ length: count }, (_, i): Session => {
    const turns = Array.from({ length: 10 }, (_, j): Turn => ({
      index: j,
      startedAt: iso(i * 6000 + j * 1000),
      endedAt: iso(i * 6000 + j * 1000 + 900),
      prompt: `Synthetic task ${i} step ${j}`,
      reply: "Synthetic reply",
      tools: [{ name: "Read", count: 1 }],
      from: null,
      added: [
        { kind: "prompt", label: "prompt", tokens: 100, blob: null },
        { kind: "tool-result", label: "Read", tokens: 2400, blob: null },
        { kind: "output", label: "reply", tokens: 400, blob: null },
      ],
      usage: {
        requests: 1,
        peak: 8000 + j * 100,
        input: 1000,
        cacheRead: 7000 + j * 100,
        cacheWrite: 0,
        output: 400,
        window: 200000,
        after: 8400 + j * 100,
      },
    }))
    const [first] = turns
    const last = turns.at(-1)
    if (!first || !last) throw new Error("Expected turns in the benchmark session")
    return {
      id: "s" + i,
      provider: "codex",
      account: { id: `codex:profile-${(i % 8).toString(16).padStart(12, "0")}`, label: "Synthetic " + (i % 8) },
      title: "Synthetic session " + i,
      subtitle: null,
      avatar: null,
      cwd: null,
      model: "gpt-5",
      role: i % 4 ? "subagent" : "chat",
      startedAt: first.startedAt,
      endedAt: last.endedAt,
      parentId: i % 4 ? "s" + (i - i % 4) : null,
      nativeId: null,
      source: null,
      turnsBefore: 0,
      carriedIn: 0,
      base: [{ kind: "system", label: "system", tokens: 1200, blob: null }],
      turns,
    }
  })
  const last = sessions.at(-1)
  if (!last) throw new Error("Expected at least one benchmark session")
  const to = last.endedAt
  return {
    version: 1,
    generatedAt: to,
    range: { from: iso(0), to },
    sessions,
    edges: sessions.flatMap((s, i) =>
      s.parentId
        ? [{
          id: "e" + i,
          kind: "subagent",
          from: s.parentId,
          to: s.id,
          at: s.startedAt,
          fromTurn: 0,
          toTurn: 0,
          subject: "Synthetic task",
          blob: null,
        }]
        : []
    ),
    blobs: {},
    images: {},
    warnings: [],
  }
}

import { carryAfter, type Edge, type EdgeKind, type Graph, type Session, type Turn } from "../lib/contract.ts"
import { cut } from "../lib/text.ts"
import { trimContent } from "./export.ts"
import type { ParentLink, Period, RawSession, SessionHistory, SessionObservation } from "./history.ts"

/** Seconds of slack when matching a message to the turn it started. */
const DELIVERY_SLACK_MS = 5_000

/**
 * Keep the turns that overlap the range; indexes stay positions in the whole session. The left-out earlier
 * turns still carry history into the first kept one, so that is returned as `carried`.
 */
function inRange(raw: RawSession, from: string, to: string): { turns: Turn[]; before: number; carried: number } {
  const turns: Turn[] = []
  const baseTokens = raw.base.reduce((n, p) => n + p.tokens, 0)
  let before = 0
  let carried = 0
  raw.turns.forEach((t, index) => {
    if (t.endedAt < from) {
      before += 1
      carried = carryAfter(carried, baseTokens, t)
    } else if (t.startedAt <= to) {
      const { fromHandle: _, ...rest } = t
      turns.push({ ...rest, index, from: null })
    }
  })
  return { turns, before, carried }
}

/** The sender's turn that was running at `at`, else the last one before it. */
function turnAt(s: Session, at: string): number | null {
  let pick: Turn | null = null
  for (const t of s.turns) if (t.startedAt <= at) pick = t
  return pick?.index ?? null
}

/** The receiver's turn the message started: the first one at or after `at`, preferring one sent by `sender`. */
function turnStartedBy(s: Session, at: string, sender: string): number | null {
  const since = new Date(new Date(at).getTime() - DELIVERY_SLACK_MS).toISOString()
  const later = s.turns.filter((t) => t.startedAt >= since)
  return (later.find((t) => t.from === sender) ?? later[0])?.index ?? null
}

function link(
  kind: EdgeKind,
  a: Session,
  b: Session,
  at: string,
  fromTurn: number | null,
  toTurn: number | null,
  subject?: string | null,
): Edge {
  return {
    id: `${kind}:${a.id}->${b.id}`,
    kind,
    from: a.id,
    to: b.id,
    fromTurn,
    toTurn,
    at,
    subject: subject ?? kind,
    blob: null,
  }
}

function createSession(id: string, observation: SessionObservation, from: string, to: string): Session | null {
  const { raw, role, account, avatar } = observation
  const { turns, before, carried } = inRange(raw, from, to)
  const [first] = turns
  if (!first) return null
  return {
    id,
    provider: raw.provider,
    account,
    role,
    title: raw.title ?? (cut(first.prompt, 80) || raw.nativeId),
    subtitle: raw.subtitle,
    avatar: avatar ?? null,
    cwd: raw.cwd,
    model: raw.model,
    startedAt: first.startedAt,
    endedAt: turns.reduce((latest, turn) => turn.endedAt > latest ? turn.endedAt : latest, first.endedAt),
    parentId: null,
    nativeId: raw.nativeId,
    source: raw.source,
    turnsBefore: before,
    carriedIn: carried,
    base: raw.base,
    turns,
  }
}

type Collected = { session: Session; raw: RawSession; parent: ParentLink | undefined }

function childEdges(child: Session, parent: Collected, relation: ParentLink, to: string): Edge[] {
  const source = parent.session
  child.parentId = source.id
  const first = child.turns[0]?.index ?? null
  const last = child.turns.at(-1)?.index ?? null
  if (relation.kind === "tool") {
    const spawn = parent.raw.spawns.find((s) => s.toolUseId === relation.toolUseId)
    const back = parent.raw.returns.find((r) => r.toolUseId === relation.toolUseId)
    const keep = (i: number | undefined) => i !== undefined && source.turns.some((t) => t.index === i) ? i : null
    const edges = [
      link("subagent", source, child, spawn?.at ?? child.startedAt, keep(spawn?.turn), first, relation.description),
    ]
    if (back) edges.push(link("subagent_done", child, source, back.at, last, keep(back.turn), relation.description))
    return edges
  }
  const edges = [link("subagent", source, child, child.startedAt, turnAt(source, child.startedAt), first, child.title)]
  const done = relation.finishedAt
  if (done && done <= to) {
    edges.push(link("subagent_done", child, source, done, last, turnAt(source, done), child.title))
  }
  return edges
}

/** Assemble the graph from normalized histories. No filesystem, SQL or HTTP access is required. */
export function assembleGraph(period: Period, history: SessionHistory): Graph {
  const from = period.from.toISOString()
  const to = period.to.toISOString()
  const records = new Map<string, Collected>()
  const sessions = new Map<string, Session>()
  const byNative = new Map<string, string>()
  const aliases = new Map<string, string>()
  for (const input of history.sessions()) {
    const known = input.nativeId && byNative.get(`${input.provider}:${input.nativeId}`)
    if (known) {
      aliases.set(input.id, known)
      continue
    }
    const observation = input.read()
    if (!observation) continue
    const session = createSession(input.id, observation, from, to)
    if (!session) continue
    const key = `${session.provider}:${session.nativeId}`
    const previous = byNative.get(key)
    if (previous && previous !== session.id) {
      aliases.set(session.id, previous)
      continue
    }
    byNative.set(key, session.id)
    records.set(session.id, { raw: observation.raw, session, parent: observation.parent })
    sessions.set(session.id, session)
  }

  const resolve = (id: string | null) => {
    if (!id) return null
    if (id.startsWith("native:")) return byNative.get(id.slice(7)) ?? null
    return aliases.get(id) ?? id
  }
  const edges: Edge[] = []
  for (const { session, raw, parent } of records.values()) {
    for (const turn of session.turns) {
      const handle = raw.turns[turn.index]?.fromHandle
      if (handle) turn.from = resolve(history.resolveHandle(handle))
    }
    if (!parent) continue
    const parentId = byNative.get(`${session.provider}:${parent.parentNativeId}`)
    const record = parentId ? records.get(parentId) : undefined
    if (record) edges.push(...childEdges(session, record, parent, to))
  }

  function endpoint(id: string | null, at: string): Session | undefined {
    if (!id) return undefined
    const existing = sessions.get(id)
    const mailbox = history.mailboxes.get(id)
    if (!mailbox) return existing
    if (existing) {
      if (at < existing.startedAt) existing.startedAt = at
      if (at > existing.endedAt) existing.endedAt = at
      return existing
    }
    const session: Session = {
      id,
      ...mailbox,
      role: "system",
      avatar: null,
      cwd: null,
      model: null,
      startedAt: at,
      endedAt: at,
      parentId: null,
      nativeId: null,
      source: null,
      turnsBefore: 0,
      carriedIn: 0,
      base: [],
      turns: [],
    }
    sessions.set(id, session)
    return session
  }
  let dropped = 0
  for (const e of history.messages()) {
    const sender = endpoint(resolve(e.from), e.at)
    const receiver = endpoint(resolve(e.to), e.at)
    if (!sender || !receiver || sender === receiver) {
      dropped++
      continue
    }
    if (e.kind === "dispatch") {
      if (receiver.role === "chat") receiver.role = "worker"
      receiver.parentId ??= sender.id
    }
    edges.push({
      ...e,
      from: sender.id,
      to: receiver.id,
      fromTurn: turnAt(sender, e.at),
      toTurn: turnStartedBy(receiver, e.at, sender.id),
    })
  }
  const warnings = [...history.warnings]
  if (dropped) {
    warnings.push(
      `${dropped} ${history.messageSource} messages had an end outside the range or unknown to this machine`,
    )
  }
  return trimContent({
    version: 1,
    range: { from, to },
    generatedAt: new Date().toISOString(),
    sessions: [...sessions.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
    edges: edges.sort((a, b) => a.at.localeCompare(b.at)),
    blobs: history.blobs,
    images: history.images,
    warnings,
  })
}

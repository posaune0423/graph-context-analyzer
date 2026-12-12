import type { Account, Agent, Edge, Graph, Provider, Session, Turn } from "../lib/contract.ts"

export interface Period {
  from: Date
  to: Date
}

export type GraphLoader = (period: Period) => Promise<Graph>

/** A parser has the sender's address. Assembly resolves it to a session and assigns the original turn index. */
export interface RawTurn extends Omit<Turn, "from" | "index"> {
  fromHandle: string | null
}

interface ToolEvent {
  toolUseId: string
  turn: number
  at: string
}

export interface RawSession extends Pick<Session, "provider" | "model" | "cwd" | "base" | "subtitle"> {
  nativeId: string
  source: string
  title: string | null
  turns: RawTurn[]
  spawns: ToolEvent[]
  returns: ToolEvent[]
  parentNativeId: string | null
  finishedAt?: string | null
}

/** A native transcript is indexed cheaply. Reading it parses its turns only when needed. */
export interface NativeTranscript {
  account: Account
  modifiedSince(since: number): boolean
  read(): RawSession | null
}

export interface ChildTranscript {
  parentNativeId: string
  toolUseId?: string
  description?: string
  account: Account
  raw: RawSession
}

export interface NativeHistory {
  provider: Provider
  transcripts: ReadonlyMap<string, NativeTranscript>
  children(): Iterable<ChildTranscript>
}

/** Sources either identify a parent's tool call or provide child lifecycle timestamps. */
export type ParentLink =
  | { kind: "tool"; parentNativeId: string; toolUseId?: string; description?: string }
  | { kind: "thread"; parentNativeId: string; finishedAt?: string | null }

export interface SessionObservation {
  raw: RawSession
  role: Agent["role"]
  account: Account
  avatar?: string | null
  parent?: ParentLink
}

/** The native identity lets resumed sessions alias the original without re-reading the transcript. */
export interface HistorySession {
  id: string
  provider: Provider
  nativeId: string | null
  read(): SessionObservation | null
}

export interface HistoryMessage extends Pick<Edge, "id" | "kind" | "at" | "subject" | "blob"> {
  from: string | null
  to: string | null
}

/** Storage-independent input to graph assembly for one requested period. */
export interface SessionHistory {
  sessions(): Iterable<HistorySession>
  /** Header-only endpoints such as an item tracker are materialized when referenced by mail. */
  mailboxes: ReadonlyMap<string, Pick<Session, "provider" | "account" | "title" | "subtitle">>
  messageSource: string
  messages(): Iterable<HistoryMessage>
  resolveHandle(handle: string): string | null
  blobs: Graph["blobs"]
  images: Graph["images"]
  warnings: string[]
}

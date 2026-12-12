import type { Account, AccountId, Graph, KnownProvider, Provider, Session } from "./contract.ts"

const providerIds = {
  claude: true,
  codex: true,
  antigravity: true,
  opencode: true,
  cursor: true,
  copilot: true,
  orca: true,
} satisfies Record<KnownProvider, true>

export function isKnownProvider(value: string | undefined): value is KnownProvider {
  return typeof value === "string" && Object.hasOwn(providerIds, value)
}

export function isAccountId(value: string): value is AccountId {
  const [provider, name, ...rest] = value.split(":")
  return (
    isKnownProvider(provider) &&
    /^(default|shared|profile-[a-f0-9]{12})$/.test(name ?? "") && !rest.length
  )
}

export function accountOf(session: Session): Account {
  const id = `${session.provider}:default` as const
  return session.account ?? { id, label: id }
}

export function forProvider(selection: ReadonlySet<AccountId>, provider: Provider): AccountId[] {
  return [...selection].filter((id) => id.startsWith(`${provider}:`))
}

/** Restrict each provider named in the selection to its selected accounts. */
export function byAccount(graph: Graph, selection: ReadonlySet<AccountId>): Graph {
  if (!selection.size) return graph
  const scopes = new Set([...selection].map((id) => id.split(":", 1)[0]))
  const sessions = graph.sessions.filter((s) => !scopes.has(s.provider) || selection.has(accountOf(s).id))
  const ids = new Set(sessions.map((s) => s.id))
  return { ...graph, sessions, edges: graph.edges.filter((e) => ids.has(e.from) && ids.has(e.to)) }
}

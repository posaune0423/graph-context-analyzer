import { DatabaseSync } from "node:sqlite"
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { Account } from "../../src/lib/contract.ts"

export const accountRange = ["--from", "2026-12-11T10:00:00Z", "--to", "2026-12-11T12:00:00Z"]
const at = "2026-12-11T10:05:00Z"

function jsonl(file: string, entries: readonly unknown[]): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n")
}

export function accountHomes(home: string): { orca: string; alternate: string; config: string } {
  const orca = path.join(home, "orca")
  const projects = path.join(home, ".claude", "projects")
  const profile = path.join(orca, "claude-profiles", "profile@example.invalid", "home")
  const alternate = path.join(home, ".codex-sandbox")
  const claude = (id: string, title: string) =>
    jsonl(path.join(projects, "demo", `${id}.jsonl`), [
      { type: "user", timestamp: at, sessionId: id, message: { role: "user", content: title } },
    ])
  claude("shared-demo", "Shared Claude transcript")
  claude("tracked-demo", "Tracked Claude transcript")
  mkdirSync(profile, { recursive: true })
  symlinkSync(projects, path.join(profile, "projects"), "dir")

  const codex = (root: string, dir: "sessions" | "archived_sessions", n: number, title: string) => {
    const id = `10000000-0000-4000-8000-00000000000${n}`
    jsonl(path.join(root, dir, `rollout-2026-12-11T10-00-00-${id}.jsonl`), [
      { type: "session_meta", timestamp: at, payload: { id } },
      {
        type: "response_item",
        timestamp: at,
        payload: { type: "message", role: "user", content: [{ type: "input_text", text: title }] },
      },
    ])
  }
  codex(path.join(home, ".codex"), "sessions", 1, "Plan the release")
  codex(alternate, "sessions", 2, "Review the account picker")
  codex(alternate, "archived_sessions", 3, "Archive the prototype")

  const db = new DatabaseSync(path.join(orca, "agent-session-domain.db"))
  db.exec("create table agent_session_records (session_id text primary key, record_json text not null)")
  const insert = db.prepare("insert into agent_session_records values (?, ?)")
  for (const id of ["tracked-instance", "resumed-instance"]) {
    insert.run(
      id,
      JSON.stringify({
        provider: "claude",
        providerHandleChain: [{ handle: { sessionId: "tracked-demo" } }],
        accountHome: { path: profile },
        createdAt: Date.parse(at),
        updatedAt: Date.parse(at),
      }),
    )
  }
  db.close()

  const config = path.join(home, "accounts.json")
  const labels: Record<string, Account["label"]> = {
    ".codex-sandbox": "Sandbox",
    [path.relative(home, profile)]: "Lab",
  }
  writeFileSync(config, JSON.stringify(labels))
  return { orca, alternate, config }
}

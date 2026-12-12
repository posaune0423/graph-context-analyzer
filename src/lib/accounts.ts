import { createHash } from "node:crypto"
import { readFileSync, realpathSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import process from "node:process"
import type { Account, AccountId, Provider } from "./contract.ts"

export function canonicalPath(dir: string): string {
  try {
    return realpathSync(dir)
  } catch {
    return path.resolve(dir)
  }
}

export function homePath(dir: string, base = process.cwd()): string {
  return dir.startsWith("~/") ? path.resolve(os.homedir(), dir.slice(2)) : path.resolve(base, dir)
}

export function readAccountLabels(file: string): ReadonlyMap<string, string> {
  let data: unknown
  try {
    data = JSON.parse(readFileSync(file, "utf8"))
  } catch {
    throw new Error("Could not read --account-config as JSON")
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("--account-config must map account home directories to display names")
  }
  const labels = new Map<string, string>()
  for (const [dir, label] of Object.entries(data)) {
    if (!dir.trim() || typeof label !== "string" || !label.trim()) {
      throw new Error("--account-config requires nonempty directories and display names")
    }
    labels.set(canonicalPath(homePath(dir, path.dirname(file))), label.trim())
  }
  return labels
}

/** Publish only neutral IDs and explicit display names. Account directory names can contain identifiers. */
export function accountLabels(
  labels?: ReadonlyMap<string, string>,
): (provider: Provider, home: string | null, shared?: boolean) => Account {
  const defaultHomes = {
    claude: canonicalPath(path.join(os.homedir(), ".claude")),
    codex: canonicalPath(path.join(os.homedir(), ".codex")),
  }
  const accounts = new Map<AccountId, Account>()
  return (provider: Provider, home: string | null, shared = false): Account => {
    const defaultHome = (provider === "claude" || provider === "codex") && home === defaultHomes[provider]
    const name = shared
      ? "shared"
      : home && !defaultHome
      ? `profile-${createHash("sha256").update(home).digest("hex").slice(0, 12)}`
      : "default"
    const id: AccountId = `${provider}:${name}`
    const known = accounts.get(id)
    if (known) return known
    const account = { id, label: (!shared && home ? labels?.get(home) : undefined) ?? id }
    accounts.set(id, account)
    return account
  }
}

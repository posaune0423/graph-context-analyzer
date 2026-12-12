// Options collect.ts and serve.ts share: where the sources live and how a time range is read.
import { spawn } from "node:child_process"
import { readdirSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import process from "node:process"
import { isAccountId } from "./account-filter.ts"
import { homePath, readAccountLabels } from "./accounts.ts"
import type { CollectOptions } from "./graph.ts"

const HOME = os.homedir()

export const SOURCE_OPTIONS = {
  "orca-dir": { type: "string", default: path.join(HOME, "Library", "Application Support", "orca") },
  "claude-dir": { type: "string", multiple: true },
  "codex-dir": { type: "string", multiple: true },
  "claude-home": { type: "string", multiple: true },
  "codex-home": { type: "string", multiple: true },
  "account-config": { type: "string" },
  account: { type: "string", multiple: true },
  "bots-dir": { type: "string", default: path.join(HOME, ".orca", "bots") },
  "orca-app": { type: "string", default: "/Applications/Orca.app" },
} as const

export const RANGE_OPTIONS = {
  from: { type: "string" },
  to: { type: "string" },
  last: { type: "string" },
} as const

export const SOURCE_USAGE =
  `Source overrides (repeatable where noted): --orca-dir, --claude-dir (projects dir, repeatable),
--codex-dir (sessions dir, repeatable), --bots-dir, --orca-app (for bot pictures)

Accounts:
  --claude-home <dir>  Add a Claude config home (repeatable).
  --codex-home <dir>   Add a Codex home with sessions and archived_sessions (repeatable).
  --account-config <file.json>  Map home paths to display names, e.g. {"~/claude-lab":"Lab"}.
                                Relative paths are relative to the config file.
  --account <id>      Show the named account within its provider (repeatable).
                      Copy the ID from the account chip tooltip or the board URL.`

type SourceArgs = {
  "orca-dir"?: string
  "claude-dir"?: string[]
  "codex-dir"?: string[]
  "claude-home"?: string[]
  "codex-home"?: string[]
  "account-config"?: string
  "bots-dir"?: string
  "orca-app"?: string
}

/** Account homes Orca keeps per profile; most link back to ~/.claude and ~/.codex, collect() dedupes. */
function profileHomes(orcaDir: string, kind: "claude-profiles" | "codex-accounts"): string[] {
  const root = path.join(orcaDir, kind)
  try {
    return readdirSync(root)
      .map((id) => path.join(root, id, "home"))
      .sort()
  } catch {
    return []
  }
}

export function accountSelection(values: string[]) {
  const ids = values.filter(isAccountId)
  if (ids.length !== values.length) throw new Error("--account requires an account ID from the board")
  return new Set(ids)
}

export function sources(args: SourceArgs): Omit<CollectOptions, "from" | "to"> {
  const env = process.env
  const orcaDir = args["orca-dir"] ?? SOURCE_OPTIONS["orca-dir"].default
  const orcaApp = args["orca-app"] ?? SOURCE_OPTIONS["orca-app"].default
  const claudeProjects = (home: string) => path.join(homePath(home), "projects")
  const codexTranscripts = (home: string) =>
    ["sessions", "archived_sessions"].map((dir) => path.join(homePath(home), dir))
  return {
    orcaDir,
    claudeRoots: [
      ...(args["claude-dir"] ?? [
        ...(env.CLAUDE_CONFIG_DIR ? [claudeProjects(env.CLAUDE_CONFIG_DIR)] : []),
        claudeProjects(path.join(HOME, ".claude")),
        ...profileHomes(orcaDir, "claude-profiles").map(claudeProjects),
      ]),
      ...(args["claude-home"] ?? []).map(claudeProjects),
    ],
    codexRoots: [
      ...(args["codex-dir"] ?? [
        ...(env.CODEX_HOME ? codexTranscripts(env.CODEX_HOME) : []),
        ...codexTranscripts(path.join(HOME, ".codex")),
        ...profileHomes(orcaDir, "codex-accounts").flatMap(codexTranscripts),
      ]),
      ...(args["codex-home"] ?? []).flatMap(codexTranscripts),
    ],
    accountLabels: args["account-config"] ? readAccountLabels(homePath(args["account-config"])) : undefined,
    botsDir: args["bots-dir"] ?? SOURCE_OPTIONS["bots-dir"].default,
    orcaAssets: path.join(orcaApp, "Contents", "Resources", "app.asar.unpacked", "out", "renderer", "assets"),
  }
}

/** Local date or datetime; a bare date as an end bound means the end of that day. */
export function parseTime(value: string, end: boolean): Date {
  const day = /^(\d{4})-(\d\d)-(\d\d)$/.exec(value)
  if (day) {
    const [y, m, d] = [Number(day[1]), Number(day[2]) - 1, Number(day[3])]
    // Local calendar arithmetic, so a daylight-saving day still ends at its own 23:59:59.999.
    const date = end ? new Date(y, m, d, 23, 59, 59, 999) : new Date(y, m, d)
    if (date.getFullYear() !== y || date.getMonth() !== m || date.getDate() !== d) {
      throw new Error(`No such date: ${value}`)
    }
    return date
  }
  const d = new Date(/^\d{4}-\d\d-\d\d \d/.test(value) ? value.replace(" ", "T") : value)
  if (Number.isNaN(d.getTime())) throw new Error(`Cannot read time: ${value}`)
  return d
}

/** The range the flags ask for; the last 24 hours when none is given. Throws on a bad or empty range. */
export function range(args: { from?: string | null; to?: string | null; last?: string | null }): {
  from: Date
  to: Date
} {
  const to = args.to ? parseTime(args.to, true) : new Date()
  let from: Date
  if (args.last) {
    const m = /^(\d+(?:\.\d+)?)([mhd])$/.exec(args.last)
    if (!m) throw new Error(`--last takes a number and m, h or d: ${args.last}`)
    from = new Date(to.getTime() - Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as "m" | "h" | "d"])
  } else {
    from = args.from ? parseTime(args.from, false) : new Date(to.getTime() - 86_400_000)
  }
  if (Number.isNaN(from.getTime())) throw new Error(`--last reaches before any representable time: ${args.last}`)
  if (from >= to) throw new Error("--from must be before --to")
  return { from, to }
}

export function openBrowser(target: string): void {
  spawn(process.platform === "darwin" ? "open" : "xdg-open", [target], { stdio: ["ignore", "ignore", "inherit"] })
}

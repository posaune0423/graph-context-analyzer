// CLI options and source discovery shared by build and serve.
import { spawn } from "node:child_process"
import { readdirSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import process from "node:process"
import { homePath, readAccountLabels } from "./accounts.ts"
import type { LocalSources } from "../adapters/local-history.ts"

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

export function sources(args: SourceArgs): LocalSources {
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
        ...(env["CLAUDE_CONFIG_DIR"] ? [claudeProjects(env["CLAUDE_CONFIG_DIR"])] : []),
        claudeProjects(path.join(HOME, ".claude")),
        ...profileHomes(orcaDir, "claude-profiles").map(claudeProjects),
      ]),
      ...(args["claude-home"] ?? []).map(claudeProjects),
    ],
    codexRoots: [
      ...(args["codex-dir"] ?? [
        ...(env["CODEX_HOME"] ? codexTranscripts(env["CODEX_HOME"]) : []),
        ...codexTranscripts(path.join(HOME, ".codex")),
        ...profileHomes(orcaDir, "codex-accounts").flatMap(codexTranscripts),
      ]),
      ...(args["codex-home"] ?? []).flatMap(codexTranscripts),
    ],
    ...(args["account-config"] ? { accountLabels: readAccountLabels(homePath(args["account-config"])) } : {}),
    botsDir: args["bots-dir"] ?? SOURCE_OPTIONS["bots-dir"].default,
    orcaAssets: path.join(orcaApp, "Contents", "Resources", "app.asar.unpacked", "out", "renderer", "assets"),
  }
}

export function openBrowser(target: string): void {
  const command = process.platform === "win32" ? "rundll32.exe" : process.platform === "darwin" ? "open" : "xdg-open"
  const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", target] : [target]
  spawn(command, args, { stdio: ["ignore", "ignore", "inherit"] })
    .on("error", (err) => process.stderr.write(`Could not open the browser: ${err.message}\n`))
}

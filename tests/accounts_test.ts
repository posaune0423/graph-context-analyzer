import { assert } from "@std/assert"
import { expect } from "@std/expect"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import type { Graph } from "../src/lib/contract.ts"
import { accountHomes, accountRange } from "./fixtures/account-homes.ts"

Deno.test("build attributes native and Orca sessions to accounts without repeating shared transcripts", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "gta-accounts-"))
  try {
    const { orca, alternate, config } = accountHomes(home)
    const json = path.join(home, "board.json")
    const run = (...args: string[]): Graph => {
      const result = new Deno.Command(Deno.execPath(), {
        args: [
          "run",
          "-A",
          "src/cli.ts",
          "build",
          ...accountRange,
          "--orca-dir",
          orca,
          "--codex-home",
          alternate,
          "--account-config",
          config,
          "--out",
          path.join(home, "board.html"),
          "--json",
          json,
          ...args,
        ],
        env: { HOME: home, CLAUDE_CONFIG_DIR: "", CODEX_HOME: "" },
        stdout: "piped",
        stderr: "piped",
      }).outputSync()
      if (!result.success) throw new Error(new TextDecoder().decode(result.stderr))
      return JSON.parse(readFileSync(json, "utf8"))
    }
    const graph = run()
    const names = graph.sessions.map((s) => [s.title, s.account?.label])
    expect(names.sort()).toEqual(
      [
        ["Shared Claude transcript", "claude:shared"],
        ["Tracked Claude transcript", "Lab"],
        ["Plan the release", "codex:default"],
        ["Review the account picker", "Sandbox"],
        ["Archive the prototype", "Sandbox"],
      ].sort(),
    )
    expect(JSON.stringify(graph.sessions.map((s) => s.account))).not.toContain("profile@example.invalid")
    const chosen = graph.sessions.find((s) => s.title === "Review the account picker")?.account?.id
    assert(chosen, "The account picker session must have an account")
    const filtered = run("--account", chosen)
    expect(filtered.sessions.map((s) => s.title).sort()).toEqual(
      [
        "Shared Claude transcript",
        "Tracked Claude transcript",
        "Review the account picker",
        "Archive the prototype",
      ].sort(),
    )
    expect(Object.values(filtered.blobs)).not.toContain("Plan the release")
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

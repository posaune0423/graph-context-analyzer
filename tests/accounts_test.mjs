import { expect } from "@std/expect"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { accountHomes, accountRange } from "./fixtures/account-homes.mjs"

Deno.test("build attributes native and Orca sessions to accounts without repeating shared transcripts", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "gta-accounts-"))
  try {
    const { orca, alternate, config } = accountHomes(home)
    const json = path.join(home, "board.json")
    const run = (...args) => {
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
      expect(new TextDecoder().decode(result.stderr)).toBe("")
      expect(result.code).toBe(0)
      return JSON.parse(readFileSync(json, "utf8"))
    }
    const graph = run()
    const names = graph.sessions.map((s) => [s.title, s.account.label])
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
    const chosen = graph.sessions.find((s) => s.title === "Review the account picker").account.id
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

import { deepStrictEqual, equal, match } from "node:assert/strict"
import { get } from "node:http"
import path from "node:path"
import config from "../deno.json" with { type: "json" }

async function run(command: string, args: string[], cwd?: string): Promise<string> {
  const { success, stdout, stderr } = await new Deno.Command(command, { args, ...(cwd === undefined ? {} : { cwd }) })
    .output()
  if (!success) throw new Error(`${command} ${args[0]} failed: ${new TextDecoder().decode(stderr)}`)
  return new TextDecoder().decode(stdout).trim()
}

const registry = Deno.args[0]
if (registry !== "npm" && registry !== "jsr") throw new Error("Specify npm or jsr")
const scratch = await Deno.makeTempDir({ prefix: "gta-package-" })
try {
  const cli = registry === "npm" ? "node" : Deno.execPath()
  const stage = path.resolve("dist/jsr")
  let args: string[]
  const env: Record<string, string> = { XDG_CACHE_HOME: path.join(scratch, "cache") }
  if (registry === "npm") {
    const archive = await run("npm", ["pack", "--silent", "--pack-destination", scratch, "./dist/npm"])
    await run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", path.join(scratch, archive)], scratch)
    const manifest = path.join(scratch, "node_modules", config.name, "package.json")
    equal(JSON.parse(await Deno.readTextFile(manifest)).name, config.name)
    const bin = path.join(scratch, "node_modules", ".bin", "gta")
    const alias = path.join(scratch, "node_modules", ".bin", "graph-context-analyzer")
    equal(await run("npx", ["--offline", `${config.name}@${config.version}`, "--version"], scratch), config.version)
    equal(await run("node", [alias, "--version"], scratch), config.version)

    args = [bin]
  } else {
    args = ["run", "--no-lock", "-A", "--config", path.join(stage, "deno.json"), path.join(stage, "src/cli.ts")]
    equal(await run(cli, [...args, "--version"], scratch), config.version)
    env["DENO_DIR"] = JSON.parse(await run(cli, ["info", "--json"])).denoDir
  }
  const root = path.join(scratch, "sources")
  await Deno.mkdir(root)
  const sourceArgs = [
    "--orca-dir",
    root,
    "--claude-dir",
    root,
    "--codex-dir",
    root,
    "--bots-dir",
    root,
    "--orca-app",
    root,
  ]
  const html = path.join(scratch, "board.html")
  const json = path.join(scratch, "graph.json")
  await run(cli, [...args, "build", "--out", html, "--json", json, ...sourceArgs], scratch)
  const saved = await Deno.readTextFile(html)
  match(saved, /<script type="application\/json" id="graph-data">/)
  match(saved, /data:image\/png;base64,/)
  deepStrictEqual(JSON.parse(await Deno.readTextFile(json)).sessions, [])
  for (const { mode } of await Promise.all([Deno.stat(html), Deno.stat(json)])) {
    if (mode === null) throw new Error("No permission mode for the packed CLI output")
    equal(mode & 0o777, 0o600)
  }

  const project = path.join(root, "sample")
  await Deno.mkdir(project)
  const sessionId = crypto.randomUUID()
  const timestamp = new Date().toISOString()
  const record = { sessionId, timestamp, type: "user", message: { role: "user", content: "Synthetic release check" } }
  await Deno.writeTextFile(path.join(project, sessionId + ".jsonl"), JSON.stringify(record) + "\n")

  const testOpener = Deno.build.os !== "windows"
  if (testOpener) {
    const opener = path.join(scratch, Deno.build.os === "darwin" ? "open" : "xdg-open")
    await Deno.writeTextFile(opener, '#!/bin/sh\nprintf "%s\\n" "$1" >&2\n', { mode: 0o755 })
    env["PATH"] = scratch + path.delimiter + Deno.env.get("PATH")
  }

  const occupied = Deno.listen({ hostname: "127.0.0.1", port: 0 })
  const checkLive = async (shouldOpen: boolean): Promise<void> => {
    const stop = new AbortController()
    const server = new Deno.Command(cli, {
      args: [...args, ...(shouldOpen ? [] : ["--no-open"]), "--port", String(occupied.addr.port), ...sourceArgs],
      env: { ...env, XDG_CACHE_HOME: path.join(scratch, shouldOpen ? "auto-open" : "no-open") },
      cwd: scratch,
      stdout: "piped",
      stderr: "piped",
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(15_000)]),
    }).spawn()
    const reader = server.stdout.pipeThrough(new TextDecoderStream()).getReader()
    const stderr = new Response(server.stderr).text()
    let url: string | undefined
    try {
      let output = ""
      while (!url) {
        // deno-lint-ignore no-await-in-loop -- Each read advances the live stdout stream.
        const { value, done } = await reader.read()
        if (done) throw new Error(`The packed CLI did not start: ${output}`)
        output += value
        url = /^board\s+(http:\/\/127\.0\.0\.1:\d+\/)/m.exec(output)?.[1]
      }
      const boardUrl = new URL(url)
      const port = boardUrl.port
      if (port === String(occupied.addr.port)) throw new Error("The CLI did not choose a free port")
      const page = await fetch(url)
      equal(page.status, 200)
      const embedded = /id="graph-data" data-live="1"[^>]*>([\s\S]*?)<\/script>/.exec(await page.text())
      if (!embedded?.[1]) throw new Error("Missing live board graph")
      const overview = JSON.parse(embedded[1])
      equal(overview.sessions.length, 1)
      const session = overview.sessions[0]
      equal(session.pendingDetails, true)
      const params = new URLSearchParams({ id: session.id, ...overview.range })
      const detail = await fetch(new URL("session.json?" + params, url))
      equal(detail.status, 200)
      const graph = await detail.json()
      equal(graph.sessions[0].id, session.id)
      equal(graph.sessions[0].turns[0].prompt, record.message.content)
      const status = await new Promise((resolve, reject) => {
        get(boardUrl, { headers: { Host: `example.invalid:${port}` } }, (response) => {
          response.resume()
          resolve(response.statusCode)
        }).on("error", reject)
      })
      equal(status, 403)
    } catch (error) {
      stop.abort()
      throw new Error(`Packed CLI stderr:\n${await stderr}`, { cause: error })
    } finally {
      await reader.cancel()
      stop.abort()
      await server.status
    }
    const stderrLines = (await stderr).trim().split(/\r?\n/)
    if (testOpener) equal(stderrLines.includes(url), shouldOpen, `Unexpected browser launch for ${url}`)
  }
  try {
    if (testOpener) await checkLive(true)
    await checkLive(false)
  } finally {
    occupied.close()
  }
} finally {
  await Deno.remove(scratch, { recursive: true })
}
// deno-lint-ignore no-console -- Print the smoke-test result for operators and CI.
console.log(`Staged ${registry} CLI passed version, build, and live session detail checks.`)

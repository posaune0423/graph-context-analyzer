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

const scratch = await Deno.makeTempDir({ prefix: "gta-npm-" })
try {
  const archive = await run("npm", ["pack", "--silent", "--pack-destination", scratch, "./dist/npm"])
  await run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", path.join(scratch, archive)], scratch)
  const manifest = path.join(scratch, "node_modules", config.name, "package.json")
  equal(JSON.parse(await Deno.readTextFile(manifest)).name, config.name)
  const bin = path.join(scratch, "node_modules", ".bin", "gta")
  const alias = path.join(scratch, "node_modules", ".bin", "graph-context-analyzer")
  equal(await run("npx", ["--offline", `${config.name}@${config.version}`, "--version"], scratch), config.version)
  equal(await run("node", [alias, "--version"], scratch), config.version)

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
  await run("node", [bin, "build", "--out", html, "--json", json, ...sourceArgs], scratch)
  const saved = await Deno.readTextFile(html)
  match(saved, /<script type="application\/json" id="graph-data">/)
  match(saved, /data:image\/png;base64,/)
  deepStrictEqual(JSON.parse(await Deno.readTextFile(json)).sessions, [])
  for (const { mode } of await Promise.all([Deno.stat(html), Deno.stat(json)])) {
    if (mode === null) throw new Error("No permission mode for the packed CLI output")
    equal(mode & 0o777, 0o600)
  }

  const occupied = Deno.listen({ hostname: "127.0.0.1", port: 0 })
  try {
    const stop = new AbortController()
    const server = new Deno.Command("node", {
      args: [bin, "--port", String(occupied.addr.port), ...sourceArgs],
      env: { XDG_CACHE_HOME: path.join(scratch, "cache") },
      cwd: scratch,
      stdout: "piped",
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(15_000)]),
    }).spawn()
    const reader = server.stdout.pipeThrough(new TextDecoderStream()).getReader()
    try {
      let output = ""
      let url: string | undefined
      while (!url) {
        // deno-lint-ignore no-await-in-loop -- Each read advances the live stdout stream.
        const { value, done } = await reader.read()
        if (done) throw new Error(`The packed CLI did not start: ${output}`)
        output += value
        url = /^board\s+(http:\/\/127\.0\.0\.1:\d+\/)/m.exec(output)?.[1]
      }
      const port = new URL(url).port
      if (port === String(occupied.addr.port)) throw new Error("The CLI did not choose a free port")
      const page = await fetch(url)
      equal(page.status, 200)
      match(await page.text(), /id="graph-data" data-live="1"/)
      const status = await new Promise((resolve, reject) => {
        get(url, { headers: { Host: `example.invalid:${port}` } }, (response) => {
          response.resume()
          resolve(response.statusCode)
        }).on("error", reject)
      })
      equal(status, 403)
    } finally {
      await reader.cancel()
      stop.abort()
      await server.status
    }
  } finally {
    occupied.close()
  }
} finally {
  await Deno.remove(scratch, { recursive: true })
}
// deno-lint-ignore no-console -- Print the smoke-test result for operators and CI.
console.log("Packed CLI passed version, build, and loopback serve checks on Node.")

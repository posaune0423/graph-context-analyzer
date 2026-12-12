import { cp, mkdir, rename, rm } from "node:fs/promises"
import path from "node:path"
import config from "../deno.json" with { type: "json" }

const dist = "dist/npm"
await mkdir("dist", { recursive: true })
const scratch = await Deno.makeTempDir({ dir: "dist", prefix: ".npm-" })
try {
  const archive = path.join(scratch, "gta.tgz")
  // The npm package exposes CLI commands. JSR checks and publishes the public types.
  const pack = await new Deno.Command(Deno.execPath(), {
    args: ["pack", "--allow-dirty", "--allow-slow-types", "--no-source-maps", "--output", archive],
  }).spawn().status
  if (!pack.success) throw new Error("deno pack failed")
  const extract = await new Deno.Command("tar", { args: ["-xzf", archive, "-C", scratch] }).spawn().status
  if (!extract.success) throw new Error("Could not extract the npm package")

  const root = path.join(scratch, "package")
  const packageFile = path.join(root, "package.json")
  const { dependencies } = JSON.parse(await Deno.readTextFile(packageFile))
  await Deno.writeTextFile(
    packageFile,
    JSON.stringify(
      {
        name: config.name,
        version: config.version,
        description:
          "Visualize local Claude Code, OpenAI Codex, and Orca transcripts, context windows, and agent handoffs.",
        type: "module",
        license: config.license,
        repository: { type: "git", url: "git+https://github.com/posaune0423/graph-context-analyzer.git" },
        keywords: [
          "ai-agents",
          "claude-code",
          "openai-codex",
          "orca",
          "cli",
          "context-engineering",
          "context-window",
          "transcripts",
          "graph-visualization",
          "visualization",
        ],
        engines: { node: ">=24" },
        bin: { gta: "bin/gta.js", "graph-context-analyzer": "bin/gta.js" },
        dependencies,
      },
      null,
      2,
    ) + "\n",
  )

  // The board bundles TypeScript imports from src/lib at runtime.
  await cp("src/lib", path.join(root, "src/lib"), { recursive: true })
  await Deno.writeTextFile(path.join(root, "deno.json"), JSON.stringify({ version: config.version }) + "\n")
  await mkdir(path.join(root, "bin"))
  await Deno.writeTextFile(
    path.join(root, "bin/gta.js"),
    '#!/usr/bin/env node\nimport { main } from "../src/cli.js"\nawait main(process.argv.slice(2))\n',
    { mode: 0o755 },
  )

  await rm(dist, { recursive: true, force: true })
  await rename(root, dist)
} finally {
  await rm(scratch, { recursive: true, force: true })
}

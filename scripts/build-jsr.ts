import { cp, mkdir, rename, rm } from "node:fs/promises"
import path from "node:path"
import config from "../deno.json" with { type: "json" }
import { boardTemplate } from "../src/lib/board-template.ts"

const dist = "dist/jsr"
await mkdir("dist", { recursive: true })
const stage = await Deno.makeTempDir({ dir: "dist", prefix: ".jsr-" })
try {
  await Promise.all(
    config.publish.include.filter((source) => source !== "deno.json").map((source) =>
      cp(source, path.join(stage, source), {
        recursive: true,
        filter: (file) => file !== path.join("src", "board"),
      })
    ),
  )
  const { name, version, license, exports, compilerOptions, publish } = config
  const imports = { "@hono/node-server": config.imports["@hono/node-server"] }
  await Deno.writeTextFile(
    path.join(stage, "deno.json"),
    JSON.stringify({ name, version, license, exports, compilerOptions, publish, imports }, null, 2) + "\n",
  )
  await Deno.writeTextFile(
    path.join(stage, "src/lib/board-template.ts"),
    `export function boardTemplate(): Promise<string> { return Promise.resolve(${
      JSON.stringify(await boardTemplate())
    }) }\n`,
  )
  await rm(dist, { recursive: true, force: true })
  await rename(stage, dist)
} finally {
  await rm(stage, { recursive: true, force: true })
}

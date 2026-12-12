#!/usr/bin/env -S deno run -A
/**
 * Run a local board of agent conversations, or export a self-contained HTML board.
 *
 * `deno run -A jsr:@posaune0423/gta --help` lists the available commands.
 *
 * @module
 */
import process from "node:process"
import pkg from "../deno.json" with { type: "json" }
import { build } from "./commands/build.ts"
import { serve } from "./commands/serve.ts"

const USAGE = `gta ${pkg.version}: every local agent conversation in a time range as one zoomable board

Usage:
  gta [serve] [options]   serve the board on localhost; pick periods from its calendar (default)
  gta build [options]     write the board for one range as a self-contained HTML file

Run gta serve --help or gta build --help for options.`

/** Run the CLI with the arguments that follow the executable name. */
export async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv
  if (command === "build") await build(rest)
  else if (command === "serve") await serve(rest)
  else if (command === "--version" || command === "-v") console.log(pkg.version)
  else if (command === "help" || ((command === "--help" || command === "-h") && rest.length === 0)) console.log(USAGE)
  else if (command === undefined || command.startsWith("-")) await serve(argv)
  else {
    console.error(`Unknown command: ${command}\n\n${USAGE}`)
    process.exit(2)
  }
}

if (import.meta.main) await main(process.argv.slice(2))

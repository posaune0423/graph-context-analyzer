#!/usr/bin/env -S deno run -A
// deno-lint-ignore-file no-console -- This CLI entry point writes user-facing output and errors.
/**
 * Explore local agent conversations on an interactive board or export them to a
 * self-contained HTML file.
 *
 * @module
 *
 * @example Show the available commands
 * ```sh
 * deno run -A jsr:@posaune0423/gta --help
 * ```
 */
import process from "node:process"
import pkg from "../deno.json" with { type: "json" }
import { build } from "./commands/build.ts"
import { serve } from "./commands/serve.ts"

const USAGE = `gta ${pkg.version}: every local agent conversation in a time range as one zoomable board

Usage:
  gta [options]           open the live board in your browser (use --no-open to skip)
  gta serve [options]     serve the board on localhost (use --open to launch your browser)
  gta build [options]     write the board for one range as a self-contained HTML file

Run gta serve --help or gta build --help for options.`

/**
 * Run the CLI with the supplied arguments. An empty array starts the local
 * board. An unknown command prints usage to standard error and exits with code 2.
 *
 * @param argv The command and options, without the runtime or script name.
 * @returns A promise that resolves when the command finishes.
 */
export async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv
  if (command === "build") await build(rest)
  else if (command === "serve") await serve(rest)
  else if (command === "--version" || command === "-v") console.log(pkg.version)
  else if (command === "help" || ((command === "--help" || command === "-h") && rest.length === 0)) console.log(USAGE)
  else if (command === undefined || command.startsWith("-")) await serve(["--open", ...argv])
  else {
    console.error(`Unknown command: ${command}\n\n${USAGE}`)
    process.exit(2)
  }
}

if (import.meta.main) await main(process.argv.slice(2))

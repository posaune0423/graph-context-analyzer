import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { record, textValue } from "./transcript.ts"
import { canonicalPath } from "../lib/accounts.ts"

type Bot = { dir: string; name: string; picture: string | null }

function bots(botsDir: string): Bot[] {
  if (!existsSync(botsDir)) return []
  return readdirSync(botsDir, { withFileTypes: true }).flatMap((d) => {
    const file = path.join(botsDir, d.name, "bot.json")
    if (!d.isDirectory() || !existsSync(file)) return []
    try {
      const bot = record(JSON.parse(readFileSync(file, "utf8")))
      return [{
        dir: canonicalPath(path.join(botsDir, d.name)),
        name: textValue(bot["name"]) ?? d.name,
        picture: textValue(bot["avatar"]) ?? null,
      }]
    } catch {
      return []
    }
  })
}

const MIME: Record<string, string> = { ".svg": "image/svg+xml", ".webp": "image/webp", ".png": "image/png" }

/** A bot picture as a data URL. "mascot:D1" is Orca's built-in mascot, bundled as D1-<hash>.svg. */
function pictureUrl(picture: string, assets: string | null): string | null {
  const mascot = /^mascot:([A-Za-z0-9]+)$/.exec(picture)?.[1]
  if (!mascot || !assets || !existsSync(assets)) return null
  const names = readdirSync(assets)
  for (const ext of [".svg", ".webp", ".png"]) {
    const name = names.find((n) => new RegExp(`^${mascot}-[A-Za-z0-9_-]{8}\\${ext}$`).test(n))
    if (name) return `data:${MIME[ext]};base64,${readFileSync(path.join(assets, name)).toString("base64")}`
  }
  return null
}

type BotIdentity = { name: string; avatar: string | null }

/** Resolve a tracked session's bot identity and embed each used mascot once. */
export function botDirectory(
  botsDir: string,
  assets: string | null,
): { find: (dir: string | null) => BotIdentity | null; images: Record<string, string> } {
  const entries = bots(botsDir)
  const images: Record<string, string> = {}
  function find(dir: string | null): BotIdentity | null {
    if (!dir) return null
    const cwd = canonicalPath(dir)
    const bot = entries.find((b) => cwd === b.dir || cwd.startsWith(b.dir + path.sep))
    if (!bot) return null
    if (bot.picture && !Object.hasOwn(images, bot.picture)) {
      const url = pictureUrl(bot.picture, assets)
      if (url) images[bot.picture] = url
    }
    return { name: bot.name, avatar: bot.picture && Object.hasOwn(images, bot.picture) ? bot.picture : null }
  }
  return { find, images }
}

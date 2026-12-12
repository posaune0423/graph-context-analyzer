/** Characters kept per blob, by what the text is. Token counts always use the full text. */
export const LIMITS = {
  base: 40_000,
  item: 8_000,
  skill: 12_000,
  prompt: 6_000,
  result: 1_000,
  reply: 2_000,
  preview: 600,
}

export function cut(text: string | null | undefined, limit: number = LIMITS.preview): string {
  if (!text) return ""
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > limit ? `${flat.slice(0, limit)}\u2026` : flat
}

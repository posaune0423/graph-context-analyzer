import type { AccountId } from "../lib/contract.ts"
import type { Period } from "./history.ts"
import { isAccountId } from "../lib/account-filter.ts"

export function accountSelection(values: string[]): Set<AccountId> {
  const ids = values.filter(isAccountId)
  if (ids.length !== values.length) throw new Error("--account requires an account ID from the board")
  return new Set(ids)
}

/** Local date or datetime; a bare date as an end bound means the end of that day. */
export function parseTime(value: string, end: boolean): Date {
  const day = /^(\d{4})-(\d\d)-(\d\d)$/.exec(value)
  if (day) {
    const [y, m, d] = [Number(day[1]), Number(day[2]) - 1, Number(day[3])]
    // Local calendar arithmetic, so a daylight-saving day still ends at its own 23:59:59.999.
    const date = end ? new Date(y, m, d, 23, 59, 59, 999) : new Date(y, m, d)
    if (date.getFullYear() !== y || date.getMonth() !== m || date.getDate() !== d) {
      throw new Error(`No such date: ${value}`)
    }
    return date
  }
  const d = new Date(/^\d{4}-\d\d-\d\d \d/.test(value) ? value.replace(" ", "T") : value)
  if (Number.isNaN(d.getTime())) throw new Error(`Cannot read time: ${value}`)
  return d
}

/** The range the flags ask for; the last 7 days when none is given. Throws on a bad or empty range. */
export function range(args: { from?: string | null; to?: string | null; last?: string | null }): Period {
  const to = args.to ? parseTime(args.to, true) : new Date()
  let from: Date
  if (args.last) {
    const m = /^(\d+(?:\.\d+)?)([mhd])$/.exec(args.last)
    if (!m) throw new Error(`--last takes a number and m, h or d: ${args.last}`)
    from = new Date(to.getTime() - Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as "m" | "h" | "d"])
  } else {
    from = args.from ? parseTime(args.from, false) : new Date(to.getTime() - (args.to ? 1 : 7) * 86_400_000)
  }
  if (Number.isNaN(from.getTime())) throw new Error(`--last reaches before any representable time: ${args.last}`)
  if (from >= to) throw new Error("--from must be before --to")
  return { from, to }
}

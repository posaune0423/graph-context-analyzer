// The header: the period, providers, accounts, counts, warnings and the bar legend.
import { forProvider } from "../lib/account-filter.ts"
import type { AccountId, Graph, Provider } from "../lib/contract.ts"
import { calendar, type Day, dayOf } from "./calendar.ts"
import { h } from "./dom.ts"
import type { AccountCount, Period } from "./filter.ts"
import { providerMark, providerName } from "./logos.ts"
import { fmtDayClock, type Group, GROUPS, type SessionView } from "./model.ts"

export type HudProps = {
  shown: Graph
  views: Iterable<SessionView>
  period: Period
  limits: Period | null // the calendar cannot leave it; null in live mode, where any past day loads
  providers: [Provider, number][] // sessions per provider in the period, hidden ones included
  hidden: ReadonlySet<Provider>
  accountGroups: ReadonlyMap<Provider, AccountCount[]>
  accounts: ReadonlySet<AccountId>
  loading: boolean
  error: string | null
}

export type HudActions = {
  pickDays: (start: Day, end: Day) => void
  toggleProvider: (p: Provider, only: boolean) => void
  toggleAccount: (provider: Provider, id: AccountId, only: boolean) => void
  resetAccounts: () => void
}

export function createHud(
  hud: HTMLElement,
  cal: HTMLElement,
  accountMenu: HTMLElement,
  actions: HudActions,
): { render: (next: HudProps) => void; closeOverlay: (restoreFocus?: boolean) => boolean } {
  let props: HudProps | null = null

  function closeCalendar(): boolean {
    if (cal.hidden) return false
    cal.hidden = true
    document.removeEventListener("pointerdown", outside, true)
    hud.querySelector(".range-button")?.setAttribute("aria-expanded", "false")
    return true
  }
  function outside(e: PointerEvent): void {
    const t = e.target as Element
    if (!cal.contains(t) && !t.closest(".range-button")) closeCalendar()
  }
  function openCalendar(anchor: HTMLElement): void {
    if (!props) return
    closeAccounts()
    const { period, limits } = props
    const r = anchor.getBoundingClientRect()
    cal.style.left = `${r.left}px`
    cal.style.top = `${r.bottom + 6}px`
    cal.hidden = false
    anchor.setAttribute("aria-expanded", "true")
    calendar(cal, {
      start: dayOf(new Date(period.from)),
      end: dayOf(new Date(period.to)),
      min: limits ? dayOf(new Date(limits.from)) : null,
      max: dayOf(limits ? new Date(limits.to) : new Date()),
      onPick: (a, b) => {
        closeCalendar()
        actions.pickDays(a, b)
      },
    })
    document.addEventListener("pointerdown", outside, true)
  }

  function closeAccounts(restoreFocus = false): boolean {
    if (accountMenu.hidden) return false
    accountMenu.hidden = true
    document.removeEventListener("pointerdown", outsideAccounts, true)
    const button = hud.querySelector<HTMLButtonElement>(".account-button")
    button?.setAttribute("aria-expanded", "false")
    if (restoreFocus) button?.focus()
    return true
  }

  function outsideAccounts(e: PointerEvent): void {
    if (e.target instanceof Element && !accountMenu.contains(e.target) && !e.target.closest(".account-button")) {
      closeAccounts()
    }
  }

  function renderAccounts(
    anchor: HTMLButtonElement,
    groups: [Provider, AccountCount[]][],
    selection: ReadonlySet<AccountId>,
  ): void {
    const focused = document.activeElement
    const active = focused instanceof HTMLButtonElement && accountMenu.contains(focused)
      ? focused.dataset["account"]
      : null
    const fields = groups.map(([provider, list]) => {
      const field = h("fieldset")
      const name = h("legend")
      name.append(providerMark(provider, "pv-logo"), providerName(provider))
      const chips = h("div", "account-chips")
      const ids = forProvider(selection, provider)
      for (const { id, label, count } of list) {
        const on = !ids.length || ids.includes(id)
        const chip = h("button", on ? "pv" : "pv off")
        chip.type = "button"
        chip.dataset["account"] = id
        chip.setAttribute("aria-pressed", String(on))
        chip.title = `${id} \u00b7 \u2325-click to show only this account`
        chip.append(h("span", "account-name", label), String(count))
        chip.addEventListener("click", (e) => actions.toggleAccount(provider, id, e.altKey))
        chips.append(chip)
      }
      field.append(name, chips)
      return field
    })
    const reset = h("button", "account-reset", "Show all accounts")
    reset.type = "button"
    reset.disabled = !selection.size
    reset.addEventListener("click", () => {
      closeAccounts(true)
      actions.resetAccounts()
    })
    accountMenu.replaceChildren(...fields, reset)
    const r = anchor.getBoundingClientRect()
    accountMenu.style.left = `${Math.max(12, Math.min(r.left, innerWidth - accountMenu.offsetWidth - 12))}px`
    accountMenu.style.top = `${r.bottom + 6}px`
    if (active) {
      const chip = [...accountMenu.querySelectorAll("button")].find((button) => button.dataset["account"] === active)
      chip?.focus()
    }
  }

  function render(next: HudProps): void {
    props = next
    const { shown, period, providers, hidden, accountGroups, accounts } = next
    const periodBtn = h("button", `period range-button${next.loading ? " loading" : ""}`)
    periodBtn.type = "button"
    periodBtn.setAttribute("aria-haspopup", "dialog")
    periodBtn.setAttribute("aria-expanded", String(!cal.hidden))
    if (next.loading) periodBtn.setAttribute("aria-busy", "true")
    periodBtn.title = "Pick the days to show"
    periodBtn.append(`${fmtDayClock(period.from)} \u2192 ${fmtDayClock(period.to)}`, h("i", "caret"))
    periodBtn.addEventListener("click", () => (cal.hidden ? openCalendar(periodBtn) : closeCalendar()))

    const items: HTMLElement[] = [periodBtn]
    if (next.error) {
      const err = h("span", "err", "could not load")
      err.title = next.error
      items.push(err)
    }
    if (providers.length > 1 || hidden.size) {
      const group = h("span", "pvs")
      group.setAttribute("role", "group")
      group.setAttribute("aria-label", "Providers")
      for (const [p, n] of providers) {
        const on = !hidden.has(p)
        const chip = h("button", on ? "pv" : "pv off")
        chip.type = "button"
        chip.setAttribute("aria-pressed", String(on))
        chip.title = `${providerName(p)}: click to ${on ? "hide" : "show"}, \u2325-click to show only ${
          providerName(p)
        }`
        chip.append(providerMark(p, "pv-logo"), String(n))
        chip.addEventListener("click", (e) => actions.toggleProvider(p, e.altKey))
        group.append(chip)
      }
      items.push(group)
    }
    const groups: [Provider, AccountCount[]][] = []
    for (const [provider] of providers) {
      const list = accountGroups.get(provider) ?? []
      if (!hidden.has(provider) && (list.length > 1 || forProvider(accounts, provider).length)) {
        groups.push([provider, list])
      }
    }
    let accountBtn: HTMLButtonElement | null = null
    if (groups.length || accounts.size) {
      const button = h("button", "period account-button")
      button.type = "button"
      button.setAttribute("aria-haspopup", "dialog")
      button.setAttribute("aria-controls", accountMenu.id)
      button.setAttribute("aria-expanded", String(!accountMenu.hidden))
      button.append(accounts.size ? "Accounts (filtered)" : "Accounts", h("i", "caret"))
      button.addEventListener("click", () => {
        if (closeAccounts()) return
        closeCalendar()
        accountMenu.hidden = false
        button.setAttribute("aria-expanded", "true")
        renderAccounts(button, groups, accounts)
        accountMenu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus()
        document.addEventListener("pointerdown", outsideAccounts, true)
      })
      accountBtn = button
      items.push(button)
    }
    const n = shown.sessions.length
    items.push(h("span", null, `${n} session${n === 1 ? "" : "s"} \u00b7 ${shown.edges.length} edges`))
    if (shown.warnings.length) {
      const k = shown.warnings.length
      const warn = h("span", "warn", `${k} unreadable source${k === 1 ? "" : "s"}`)
      warn.title = shown.warnings.join("\n")
      items.push(warn)
    }
    if (!n) items.push(h("span", null, "no agent sessions in this range"))
    items.push(legend(next.views))
    const accountButtonFocused = document.activeElement === hud.querySelector(".account-button")
    hud.replaceChildren(...items)
    if (accountButtonFocused) (accountBtn ?? periodBtn).focus()
    if (!accountMenu.hidden) {
      if (accountBtn) renderAccounts(accountBtn, groups, accounts)
      else closeAccounts()
    }
  }

  return { render, closeOverlay: (restoreFocus = true) => closeAccounts(restoreFocus) || closeCalendar() }
}

function legend(views: Iterable<SessionView>): HTMLElement {
  const present = new Set<Group>()
  for (const v of views) for (const t of v.turns) for (const seg of t.segs) present.add(seg.group)
  const el = h("span", "legend")
  for (const g of Object.keys(GROUPS) as Group[]) {
    if (!present.has(g)) continue
    const item = h("span", g === "rest" ? "rest" : null)
    const sw = h("i", "sw")
    sw.style.background = GROUPS[g].color
    item.append(sw, GROUPS[g].label)
    el.append(item)
  }
  return el
}

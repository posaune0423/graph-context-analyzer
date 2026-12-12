import { equal, ok } from "node:assert/strict"
import { parseArgs } from "node:util"
import { type Browser, chromium, type Page } from "npm:playwright-core@1.65.2"
import { accountOf, byAccount } from "../src/lib/account-filter.ts"
import type { AccountId, Graph } from "../src/lib/contract.ts"
import { renderBoard } from "../src/lib/render.ts"
import { boardLoadGraph } from "../tests/fixtures/board-load.ts"

type PanTiming = { drawP95Ms: number; intervalP95Ms: number }

type BoardTiming = { firstDrawMs: number; fit: PanTiming; zoom100: PanTiming; resetMs: number }

async function pan(page: Page): Promise<PanTiming> {
  return await page.evaluate(async () => {
    const board = document.getElementById("board")
    const canvas = document.getElementById("canvas")
    if (!board || !(canvas instanceof HTMLCanvasElement)) throw Error("Expected a board and Canvas")
    const beforePan = canvas.toDataURL()
    const native = globalThis.requestAnimationFrame.bind(globalThis)
    const next = () => new Promise<number>((resolve) => native(resolve))
    const durations: number[] = []
    const intervals: number[] = []
    const raf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = (cb) =>
      native((t) => {
        const start = performance.now()
        cb(t)
        durations.push(performance.now() - start)
      })
    try {
      let previous = await next()
      for (let i = 0; i < 32; i++) {
        board.dispatchEvent(
          new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: i % 2 ? 3 : -3, deltaY: 0.5 }),
        )
        // deno-lint-ignore no-await-in-loop -- Measure exactly one animation frame after each synthetic pan.
        const now = await next()
        if (durations.length !== i + 1) throw Error("Expected one board frame per pan")
        intervals.push(now - previous)
        previous = now
      }
    } finally {
      globalThis.requestAnimationFrame = raf
    }
    if (canvas.toDataURL() === beforePan) throw Error("Panning left the Canvas unchanged")
    const p95 = (xs: number[]) => {
      const value = xs.sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1]
      if (value === undefined) throw Error("Expected at least one pan timing")
      return value
    }
    return { drawP95Ms: p95(durations), intervalP95Ms: p95(intervals) }
  })
}

function hudCounts({ sessions, edges }: Graph): string {
  return `${sessions.length} session${sessions.length === 1 ? "" : "s"} \u00b7 ${edges.length} edges`
}

async function measure(
  page: Page,
  url: string,
  account: AccountId,
  allCounts: string,
  accountCounts: string,
): Promise<BoardTiming> {
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  equal((await page.goto(url))?.status(), 200)
  // The board records ready after its first synchronous draw, which also sets the Canvas detail level.
  await page.locator("#canvas[data-level]").waitFor()
  const firstDrawMs = await page.evaluate(() => Number(document.body.dataset["ready"]))
  ok(firstDrawMs > 0)
  const hud = page.locator("#hud")
  const counts = hud.getByText(allCounts, { exact: true })
  ok(await counts.isVisible(), `Expected initial HUD to show ${allCounts}`)
  const fit = await pan(page)
  await page.locator("#zoom-pct").click()
  await page.waitForFunction(() => document.querySelector("#zoom-pct")?.textContent === "100%")
  await page.locator("#canvas").press("ArrowDown")
  await page.waitForFunction(() => document.querySelector("#announce")?.textContent?.includes("Synthetic"))
  // Allow keyboard focus to finish centering the visible card before measuring detail-level panning.
  await page.waitForTimeout(280)
  const zoom100 = await pan(page)
  await page.locator(".account-button").click()
  const chips = page.locator("button[data-account]")
  equal(await chips.count(), 8)
  await page.locator(`button[data-account="${account}"]`).click({ modifiers: ["Alt"] })
  ok(await hud.getByText(accountCounts, { exact: true }).isVisible(), `Expected ${account} to show ${accountCounts}`)
  const resetMs = await page.locator(".account-reset").evaluate(async (button) => {
    if (!(button instanceof HTMLButtonElement) || button.disabled) throw Error("Expected enabled account reset")
    const start = performance.now()
    button.click()
    return await new Promise<number>((r) => requestAnimationFrame(() => r(performance.now() - start)))
  })
  ok(await counts.isVisible(), `Expected restored HUD to show ${allCounts}`)
  equal(errors.length, 0, errors.join("\n"))
  return { firstDrawMs, fit, zoom100, resetMs }
}

const { values, positionals } = parseArgs({
  args: Deno.args,
  options: { repeat: { type: "string", default: "1" } },
  allowPositionals: true,
})
const repetitions = Number(values.repeat)
const sizes = positionals.length ? positionals.map(Number) : [100]
ok(Number.isSafeInteger(repetitions) && repetitions > 0, "Expected a positive integer for --repeat")
ok(sizes.every((s) => [100, 1000, 5000, 20000].includes(s)), "Supported sizes: 100, 1000, 5000, 20000")
async function benchmark(browser: Browser, sessions: number, repetitions: number): Promise<void> {
  const graph = boardLoadGraph(sessions)
  const [first] = graph.sessions
  ok(first, "Expected the benchmark fixture to have a session")
  const account = accountOf(first).id
  const allCounts = hudCounts(graph)
  const accountCounts = hudCounts(byAccount(graph, new Set([account])))
  const html = new TextEncoder().encode(await renderBoard(graph, { live: true }))
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen(): void {} },
    (req) =>
      new URL(req.url).pathname === "/"
        ? new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } })
        : new Response(null, { status: 404 }),
  )
  async function measureRun(run: number): Promise<void> {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
    try {
      const timing = await measure(page, `http://127.0.0.1:${server.addr.port}/`, account, allCounts, accountCounts)
      // deno-lint-ignore no-console -- Emit one result per run for benchmark consumers.
      console.log(JSON.stringify({ chromium: browser.version(), sessions, run, ...timing }))
    } finally {
      await page.close()
    }
  }
  try {
    for (let run = 1; run <= repetitions; run++) {
      // deno-lint-ignore no-await-in-loop -- Concurrent pages would interfere with frame timing.
      await measureRun(run)
    }
  } finally {
    await server.shutdown()
  }
}

const browser = await chromium.launch()
try {
  for (const sessions of sizes) {
    // deno-lint-ignore no-await-in-loop -- Finish each fixture before starting another benchmark.
    await benchmark(browser, sessions, repetitions)
  }
} finally {
  await browser.close()
}

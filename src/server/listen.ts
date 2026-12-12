import { once } from "node:events"

export const HOSTNAME = "127.0.0.1"

export async function listen(port: number, handle: (req: Request) => Promise<Response>): Promise<number> {
  if (typeof Deno !== "undefined") {
    return Deno.serve({ hostname: HOSTNAME, port, onListen(): void {} }, handle).addr.port
  }
  const { createAdaptorServer } = await import("@hono/node-server")
  const server = createAdaptorServer({ fetch: handle, overrideGlobalObjects: false })
  server.setTimeout(120_000)
  const listening = once(server, "listening")
  server.listen(port, HOSTNAME)
  await listening
  const addr = server.address()
  if (!addr || typeof addr === "string") throw new Error("The board server did not bind to TCP")
  return addr.port
}

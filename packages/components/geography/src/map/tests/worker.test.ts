import { MessageChannel } from "node:worker_threads"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { mapGround, blocks, clearGeoTiles } from "../cache"
import { geoTileWorkers, type GeoWorker } from "../pool"
import { geoTiles, readTilesFrom, type GeoTileSet } from "../tiles"

let remove = () => {}
const closed = vi.fn()

/** A worker in this thread, over a real channel: messages are cloned and their arrays handed over as they are to one. */
function near(serve: (scope: never) => void): { worker: GeoWorker; fail: () => void } {
    const { port1, port2 } = new MessageChannel()
    const failing: ((event: unknown) => void)[] = []
    const scope = (port: typeof port1) => ({
        postMessage: (message: unknown, transfer: ArrayBuffer[]) => port.postMessage(message, transfer),
        addEventListener: (type: string, listener: (event: never) => void) => {
            if (type === "error") failing.push(listener as never)
            else port.on("message", (data) => listener({ data } as never))
        },
    })
    serve(scope(port2) as never)
    return {
        worker: { ...scope(port1), terminate: () => { closed(); port1.close() } } as GeoWorker,
        fail: () => failing.forEach((listener) => listener({ message: "gone" })),
    }
}

const empty = (asked: string[]): GeoTileSet => ({
    map: { maxZoom: 14, tile: async (z, x, y) => { asked.push(`${z}/${x}/${y}`); return new Uint8Array([0x1a, 0]) } },
})

beforeEach(() => {
    geoTiles.reset()
    clearGeoTiles()
    closed.mockClear()
})

afterEach(() => {
    remove()
    readTilesFrom(geoTiles)
})

it("makes a tile in a worker from the bytes the map's own source answers", async () => {
    const asked: string[] = []
    geoTiles.use(empty(asked))
    // Its own copy of the modules, as a worker has.
    vi.resetModules()
    const { serveGeoTiles } = await import("../../worker")
    remove = geoTileWorkers(() => near(serveGeoTiles as never).worker, 1)
    const made = await mapGround.get("3/2/2")
    expect(made!.paint).toBeDefined()
    expect(asked).toEqual(["3/2/2"])
    // The same picture again, for the trees that stand on it.
    expect(await blocks.get("14/5/5")).not.toBeNull()
})

it("reports what the source could not answer, and asks again", async () => {
    let online = false
    geoTiles.use({ map: { maxZoom: 14, tile: async () => { if (online) return new Uint8Array([0x1a, 0]); throw Object.assign(new Error("offline"), { retryable: false }) } } })
    vi.resetModules()
    const { serveGeoTiles } = await import("../../worker")
    vi.spyOn(console, "warn").mockImplementation(() => {})
    remove = geoTileWorkers(() => near(serveGeoTiles as never).worker, 1)
    expect(await mapGround.get("3/2/2")).toBeNull()
    expect(mapGround.failure("3/2/2")).toContain("offline")
    online = true
    expect(await mapGround.get("3/2/2")).not.toBeNull()
    expect(mapGround.failure("3/2/2")).toBeNull()
})

it("goes on beside the map when a worker breaks down", async () => {
    geoTiles.use(empty([]))
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const silent = near(() => {})
    remove = geoTileWorkers(() => silent.worker, 1)
    const waiting = mapGround.get("3/2/2")
    await Promise.resolve()
    silent.fail()
    expect(await waiting).not.toBeNull()
    expect(closed).toHaveBeenCalledOnce()
    expect(await mapGround.get("3/3/3")).not.toBeNull()
})

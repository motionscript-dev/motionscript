import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { footprintsOf, heights } from "../bake"
import { clearGeoTiles, landforms, mapGround, names } from "../cache"
import { geoPmtilesSource, geoTiles, httpRange } from "../tiles"
import { box, mvt, png, terrarium } from "./make"

const tile = (z: number, x: number, y: number) => Uint8Array.from([z, x, y])
const answer = (bytes: Uint8Array | null, init: ResponseInit = {}) => new Response(bytes as BodyInit | null, init)

beforeEach(() => {
    geoTiles.reset()
    clearGeoTiles()
})
afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    vi.restoreAllMocks()
    geoTiles.reset()
})

describe("geoTiles", () => {
    it("asks each set in order, and the next where one has no tile", async () => {
        geoTiles.use({ map: { maxZoom: 14, tile: async (z, x, y) => (x === 1 ? tile(z, x, y) : null) } })
        geoTiles.use({ map: { maxZoom: 14, tile: async () => Uint8Array.from([9]) } })
        expect([...(await geoTiles.resolve("map", 3, 1, 2))!.bytes]).toEqual([3, 1, 2])
        expect([...(await geoTiles.resolve("map", 3, 2, 2))!.bytes]).toEqual([9])
    })

    it("answers past the data's deepest zoom with the tile above", async () => {
        geoTiles.use({ map: { maxZoom: 14, tile: async (z, x, y) => tile(z, x % 256, y % 256) } })
        expect(await geoTiles.resolve("map", 16, 4 * 100 + 3, 4 * 50 + 1)).toMatchObject({ z: 14, x: 100, y: 50 })
    })

    it("draws buildings from the map's own tiles unless a set has some", async () => {
        const stop = geoTiles.use({ map: { maxZoom: 14, tile: async () => Uint8Array.from([1]) } })
        expect(geoTiles.has("buildings")).toBe(true)
        expect(geoTiles.has("terrain")).toBe(false)
        expect((await geoTiles.resolve("buildings", 14, 0, 0))!.bytes[0]).toBe(1)
        stop()
        expect(geoTiles.has("map")).toBe(false)
    })

    it("fills in a template, reads a TileJSON, and takes a missing tile for an empty place", async () => {
        const asked: string[] = []
        vi.stubGlobal("fetch", async (url: string) => {
            asked.push(url)
            if (url.endsWith("planet")) return new Response(JSON.stringify({ tiles: ["https://t.example/{z}/{x}/{y}.pbf"], maxzoom: 12 }))
            return url.includes("/7/") ? answer(null, { status: 404 }) : answer(Uint8Array.from([5]))
        })
        geoTiles.use({ map: "https://t.example/planet", terrain: { url: "https://t.example/{z}/{x}/{y}.png", maxZoom: 13 } })
        expect((await geoTiles.resolve("map", 13, 4, 8))!.z).toBe(12)
        expect(await geoTiles.resolve("terrain", 7, 1, 1)).toBeNull()
        expect(asked).toEqual(["https://t.example/planet", "https://t.example/12/2/4.pbf", "https://t.example/7/1/1.png"])
    })

    it("tries a failed request again before giving up on a tile", async () => {
        vi.useFakeTimers()
        let calls = 0
        vi.stubGlobal("fetch", async () => (++calls < 3 ? answer(null, { status: 503 }) : answer(Uint8Array.from([5]))))
        geoTiles.use({ map: "https://t.example/{z}/{x}/{y}.pbf" })
        const found = geoTiles.resolve("map", 1, 0, 0)
        await vi.runAllTimersAsync()
        expect((await found)!.bytes[0]).toBe(5)
        expect(calls).toBe(3)
    })

    it("asks a source that has stopped answering once a tile, and is patient with it again after", async () => {
        vi.useFakeTimers()
        let online = false
        let calls = 0
        vi.stubGlobal("fetch", async () => {
            calls++
            if (!online) throw new TypeError("Failed to fetch")
            return answer(Uint8Array.from([5]))
        })
        geoTiles.use({ map: "https://t.example/{z}/{x}/{y}.pbf" })
        const lost = expect(geoTiles.resolve("map", 2, 0, 0)).rejects.toThrow("Failed to fetch")
        await vi.runAllTimersAsync()
        await lost
        expect(calls).toBe(3)

        await expect(geoTiles.resolve("map", 2, 1, 0)).rejects.toThrow("Failed to fetch")
        expect(calls).toBe(4)

        online = true
        expect((await geoTiles.resolve("map", 2, 1, 0))!.bytes[0]).toBe(5)
        online = false
        const dropped = expect(geoTiles.resolve("map", 2, 2, 0)).rejects.toThrow("Failed to fetch")
        await vi.runAllTimersAsync()
        await dropped
        expect(calls).toBe(8)
    })

    it("keeps to a few dozen requests at once", async () => {
        let [live, peak] = [0, 0]
        vi.stubGlobal("fetch", async () => {
            peak = Math.max(peak, ++live)
            await new Promise((resolve) => setTimeout(resolve, 1))
            live--
            return answer(Uint8Array.from([5]))
        })
        geoTiles.use({ map: "https://t.example/{z}/{x}/{y}.pbf" })
        await Promise.all(Array.from({ length: 200 }, (_, i) => geoTiles.resolve("map", 10, i, 0)))
        expect(peak).toBe(32)
        expect(live).toBe(0)
    })
})

describe("byte ranges", () => {
    it("asks for the bytes it needs", async () => {
        const fetched = vi.fn(async (_url: string, _init?: RequestInit) => answer(Uint8Array.from([1, 2]), { status: 206 }))
        vi.stubGlobal("fetch", fetched)
        expect([...(await httpRange("https://t.example/map.pmtiles")(100, 2))]).toEqual([1, 2])
        expect(fetched.mock.calls[0][1]?.headers).toEqual({ range: "bytes=100-101" })
    })

    it("reads a small file once where a server ignores ranges, and refuses a large one", async () => {
        const fetched = vi.fn(async () => answer(Uint8Array.from([0, 1, 2, 3]), { status: 200, headers: { "content-length": "4" } }))
        vi.stubGlobal("fetch", fetched)
        const read = httpRange("https://t.example/map.pmtiles")
        expect([...(await read(1, 2))]).toEqual([1, 2])
        expect([...(await read(2, 2))]).toEqual([2, 3])
        expect(fetched).toHaveBeenCalledTimes(1)
        vi.stubGlobal("fetch", async () => answer(Uint8Array.from([0]), { status: 200, headers: { "content-length": "140000000000" } }))
        await expect(httpRange("https://t.example/planet.pmtiles")(0, 10)).rejects.toThrow("does not answer byte ranges")
    })

    it("says what is wrong with an address that is no archive", async () => {
        const source = geoPmtilesSource(async () => new TextEncoder().encode("<html>".repeat(40)))
        await expect(source.tile(0, 0, 0)).rejects.toThrow("not a PMTiles archive")
    })
})

describe("a map's tiles", () => {
    it("cuts a place the data leaves out from the zoom above", async () => {
        const land = mvt({ water: [{ type: 3, parts: [box(0, 0, 4096, 4096)], properties: { class: "lake" } }] })
        geoTiles.use({ map: { maxZoom: 14, tile: async (z) => (z <= 5 ? land : null) } })
        const ground = await mapGround.get("8/3/3")
        expect(ground!.paint.data[(256 * 512 + 256) * 4]).toBe(255)
    })

    it("carries the ground on past the edge of an area's elevation, not down to the sea", async () => {
        const high = png(8, 8, () => terrarium(1200))
        geoTiles.use({ terrain: { maxZoom: 13, tile: async (z, x) => (z <= 6 || x === 40 ? high : null) } })
        expect(new Set((await heights.get("9/41/20"))!.data)).toEqual(new Set([1200]))
        const land = await landforms.get("9/40/20")
        const slopes = land!.slopes.data as Uint8Array
        expect(new Set(slopes.filter((_, i) => i % 4 < 2))).toEqual(new Set([128]))
        expect(new Set(land!.heights)).toEqual(new Set([1200]))
    })

    it("reads the names of places in their languages, each in the tile it stands on, and of streets long enough", async () => {
        const tile = mvt({
            places: [
                { type: 1, parts: [[[1000, 1000]]], properties: { kind: "locality", name: "Wien", "name:en": "Vienna", min_zoom: 5, population_rank: 12 } },
                { type: 1, parts: [[[-50, 1000]]], properties: { kind: "locality", name: "Next door" } },
                { type: 1, parts: [[[2000, 1000]]], properties: { kind: "locality" } },
            ],
            roads: [
                { type: 2, parts: [[[0, 2000], [4096, 2000]]], properties: { kind: "major_road", kind_detail: "primary", name: "Ringstrasse" } },
                { type: 2, parts: [[[0, 3000], [200, 3000]]], properties: { kind: "minor_road", kind_detail: "residential", name: "Gasse" } },
            ],
        })
        geoTiles.use({ map: { maxZoom: 15, tile: async () => tile } })
        const found = await names.get("15/100/100")
        expect(found!.places.map((p) => [p.kind, p.names.en, p.names[""]])).toEqual([["city", "Vienna", "Wien"]])
        expect(found!.streets.map((s) => s.name)).toEqual(["Ringstrasse"])
    })

    it("enlarges elevation inside its own edges", async () => {
        const ramp = png(8, 8, (x) => terrarium(x * 100))
        geoTiles.use({ terrain: { maxZoom: 5, tile: async () => ramp } })
        const west = await heights.get("6/0/0")
        const east = await heights.get("6/1/0")
        expect(Math.max(...west!.data)).toBeLessThan(400)
        expect(Math.min(...east!.data)).toBeGreaterThan(300)
        expect(Math.max(...east!.data)).toBe(700)
    })

    it("takes buildings at 14 from the four tiles below where the data goes to 15, each once", async () => {
        const quarter = mvt({ buildings: [{ type: 3, parts: [box(1000, 1000, 2000, 2000)], properties: { height: 20 } }, { type: 3, parts: [box(4090, 0, 4200, 50)], properties: { height: 20 } }] })
        geoTiles.use({ map: { maxZoom: 15, tile: async (z) => (z === 15 ? quarter : null) } })
        // One in each quarter; the one past a quarter's edge is its neighbour's to draw.
        expect(await footprintsOf(14, 3, 3)).toHaveLength(4)
    })

    it("leaves a tile that cannot be read empty, says why once, and asks again next time", async () => {
        vi.useFakeTimers()
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
        let broken = true
        geoTiles.use({ terrain: { maxZoom: 5, tile: async () => { if (broken) throw new Error("offline"); return png(4, 4, () => terrarium(7)) } } })
        const first = Promise.all([heights.get("5/1/1"), heights.get("5/2/1")])
        await vi.runAllTimersAsync()
        expect(await first).toEqual([null, null])
        expect(warn).toHaveBeenCalledTimes(1)
        broken = false
        expect((await heights.get("5/1/1"))!.data[0]).toBe(7)
    })

    it("forgets what it read when the tiles change", async () => {
        const stop = geoTiles.use({ terrain: { maxZoom: 5, tile: async () => png(4, 4, () => terrarium(7)) } })
        await heights.get("5/1/1")
        expect(heights.peek("5/1/1")!.data[0]).toBe(7)
        stop()
        geoTiles.use({ terrain: { maxZoom: 5, tile: async () => png(4, 4, () => terrarium(9)) } })
        expect(heights.peek("5/1/1")).toBeUndefined()
        expect((await heights.get("5/1/1"))!.data[0]).toBe(9)
    })
})

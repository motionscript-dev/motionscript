/// <reference types="node" />
import { gzipSync } from "node:zlib"
import { describe, expect, it } from "vitest"

import { decodeHeights } from "../elevation"
import { footprints, mapFeatures } from "../features"
import { gunzipIfNeeded } from "../inflate"
import { decodeMvt, polygonsOf } from "../mvt"
import { findEntry, readDirectory, readHeader, tileId } from "../pmtiles"
import { decodePng } from "../png"
import { box, mvt, png, terrarium } from "./make"

describe("a vector tile", () => {
    const tile = mvt({
        water: [{ type: 3, id: 7, parts: [box(0, 0, 2048, 4096), box(512, 1024, 1024, 2048).reverse()], properties: { class: "ocean", depth: 12.5, salt: true } }],
        unwanted: [{ type: 1, parts: [[[1, 1]]] }],
    })

    it("reads the layers asked for, their properties, and geometry as fractions of the tile", () => {
        const layers = decodeMvt(tile, new Set(["water"]))
        expect([...layers.keys()]).toEqual(["water"])
        const [f] = layers.get("water")!
        expect(f.properties).toEqual({ class: "ocean", depth: 12.5, salt: true })
        expect([...f.parts[0]]).toEqual([0, 0, 0.5, 0, 0.5, 1, 0, 1])
    })

    it("gives a hole to the ring it is cut from", () => {
        const polygons = polygonsOf(decodeMvt(tile, new Set(["water"])).get("water")![0].parts)
        expect(polygons).toHaveLength(1)
        expect(polygons[0]).toHaveLength(2)
    })
})

describe("the ground in a tile", () => {
    it("reads OpenMapTiles", () => {
        const f = mapFeatures(mvt({
            water: [{ type: 3, parts: [box(0, 0, 9, 9)], properties: { class: "ocean" } }, { type: 3, parts: [box(20, 0, 29, 9)], properties: { class: "lake" } }],
            landcover: [{ type: 3, parts: [box(0, 0, 9, 9)], properties: { class: "wood" } }, { type: 3, parts: [box(0, 0, 9, 9)], properties: { class: "ice" } }],
            transportation: [
                { type: 2, parts: [[[0, 0], [9, 9]]], properties: { class: "motorway", ramp: 1 } },
                { type: 2, parts: [[[0, 0], [9, 9]]], properties: { class: "motorway", brunnel: "tunnel" } },
                { type: 2, parts: [[[0, 0], [9, 9]]], properties: { class: "minor" } },
                { type: 2, parts: [[[0, 0], [9, 9]]], properties: { class: "rail" } },
            ],
            boundary: [
                { type: 2, parts: [[[0, 0], [9, 9]]], properties: { admin_level: 2 } },
                { type: 2, parts: [[[0, 0], [9, 9]]], properties: { admin_level: 2, maritime: 1 } },
                { type: 2, parts: [[[0, 0], [9, 9]]], properties: { admin_level: 4 } },
            ],
        }))
        expect([f.water.length, f.sea.length, f.park.length]).toEqual([2, 1, 1])
        expect(f.roads.map(({ kind, link, lines }) => [kind, link, lines.length])).toEqual([["motorway", true, 1], ["street", false, 1]])
        expect(f.boundaries.map(({ level, lines }) => [level, lines.length])).toEqual([["country", 1], ["state", 1]])
    })

    it("reads Protomaps, without the land cover that ends part of the way down", () => {
        const f = mapFeatures(mvt({
            landcover: [{ type: 3, parts: [box(0, 0, 9, 9)], properties: { kind: "forest" } }],
            landuse: [{ type: 3, parts: [box(0, 0, 9, 9)], properties: { kind: "park" } }],
            roads: [
                { type: 2, parts: [[[0, 0], [9, 9]]], properties: { kind: "highway", kind_detail: "motorway" } },
                { type: 2, parts: [[[0, 0], [9, 9]]], properties: { kind: "highway", kind_detail: "motorway", is_tunnel: true } },
                { type: 2, parts: [[[0, 0], [9, 9]]], properties: { kind: "minor_road", kind_detail: "residential" } },
            ],
            boundaries: [{ type: 2, parts: [[[0, 0], [9, 9]]], properties: { kind: "country", kind_detail: 2 } }],
        }))
        expect(f.park).toHaveLength(1)
        expect(f.roads.map(({ kind }) => kind)).toEqual(["motorway", "street"])
        expect(f.boundaries.map(({ level }) => level)).toEqual(["country"])
    })

    it("reads a building's height and base under each schema's names, and guesses a height nobody mapped", () => {
        const one = (layer: string, properties: Record<string, string | number | boolean>) => footprints(mvt({ [layer]: [{ type: 3, parts: [box(0, 0, 9, 9)], properties }] }))[0]
        expect(one("building", { render_height: 40, render_min_height: 10 })).toMatchObject({ height: 40, base: 10 })
        expect(one("buildings", { height: 25.5, min_height: 5 })).toMatchObject({ height: 25.5, base: 5 })
        expect(one("building", {}).height).toBeGreaterThan(2)
        expect(footprints(mvt({ building: [{ type: 3, parts: [box(0, 0, 9, 9)], properties: { hide_3d: true } }] }))).toEqual([])
    })
})

describe("a PMTiles archive", () => {
    it("numbers tiles along the format's Hilbert curve", () => {
        expect([[0, 0, 0], [1, 0, 0], [1, 0, 1], [1, 1, 1], [1, 1, 0], [2, 0, 0]].map(([z, x, y]) => tileId(z, x, y))).toEqual([0, 1, 2, 3, 4, 5])
        expect(tileId(12, 3423, 1763)).toBe(19078479)
        // Past 32 bits, where bitwise arithmetic would wrap.
        expect(tileId(20, 0, 0)).toBe((4 ** 20 - 1) / 3)
    })

    it("reads a directory's deltas, runs and following offsets", () => {
        const entries = readDirectory(Uint8Array.from([3, 5, 1, 10, 1, 4, 1, 100, 50, 20, 1, 0, 0]))
        expect(entries).toEqual([
            { tileId: 5, runLength: 1, length: 100, offset: 0 },
            { tileId: 6, runLength: 4, length: 50, offset: 100 },
            { tileId: 16, runLength: 1, length: 20, offset: 150 },
        ])
        expect([4, 5, 9, 10, 16, 17].map((id) => findEntry(entries, id)?.tileId ?? null)).toEqual([null, 5, 6, null, 16, null])
    })

    it("refuses what is not one", () => {
        expect(() => readHeader(new TextEncoder().encode("<!doctype html><title>404</title>"))).toThrow("not a PMTiles archive")
        expect(() => readDirectory(Uint8Array.from([3, 5]))).toThrow("cut short")
    })

    it("unpacks a tile that arrived gzipped and leaves one that did not", async () => {
        const plain = Uint8Array.from([26, 3, 1, 2, 3])
        expect([...(await gunzipIfNeeded(gzipSync(plain)))]).toEqual([...plain])
        expect([...(await gunzipIfNeeded(plain))]).toEqual([...plain])
    })
})

describe("an elevation tile", () => {
    it("reads a PNG whatever filter each row was written with", async () => {
        const pixel = (x: number, y: number) => [(x * 37 + y * 11) % 256, (x * y) % 256, (255 - x * 3 + y) % 256] as const
        const { width, height, channels, data } = await decodePng(png(20, 15, pixel))
        expect([width, height, channels]).toEqual([20, 15, 3])
        for (let y = 0; y < 15; y++) for (let x = 0; x < 20; x++) expect([...data.subarray((y * 20 + x) * 3, (y * 20 + x) * 3 + 3)], `${x},${y}`).toEqual([...pixel(x, y)])
    })

    it("reads metres above and below the sea", async () => {
        const { size, data } = await decodeHeights(png(4, 4, (x) => terrarium([4478.5, 0, -11.25, 8848][x])))
        expect(size).toBe(4)
        expect([...data.subarray(0, 4)]).toEqual([4478.5, 0, -11.25, 8848])
    })
})

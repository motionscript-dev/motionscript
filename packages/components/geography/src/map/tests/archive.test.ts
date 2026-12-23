/// <reference types="node" />
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

// @ts-expect-error a script, in plain JavaScript
import { COMPRESSION, PmtilesWriter, TILE_TYPE } from "../../../scripts/lib/pmtiles.mjs"
import { PmtilesArchive, tileId } from "../pmtiles"

// What `scripts/maps.mjs` writes, read back the way a map reads it.
let folder = ""
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "geo-archive-")) })
afterEach(() => rmSync(folder, { recursive: true, force: true }))

const FINISH = { type: TILE_TYPE.png, compression: COMPRESSION.none, zooms: [0, 8], bounds: [-72, 42, -71, 43] }

async function written(tiles: readonly (readonly [z: number, x: number, y: number, bytes: Uint8Array])[]) {
    const file = join(folder, "map.pmtiles")
    const writer = new PmtilesWriter(file)
    for (const [z, x, y, bytes] of [...tiles].sort((a, b) => tileId(a[0], a[1], a[2]) - tileId(b[0], b[1], b[2]))) await writer.add(tileId(z, x, y), bytes)
    const size: number = await writer.finish(FINISH)
    const whole = readFileSync(file)
    expect(size).toBe(whole.length)
    let reads = 0
    const archive = new PmtilesArchive(async (offset, length) => {
        reads++
        return new Uint8Array(whole.subarray(offset, offset + length))
    })
    return { archive, whole, reads: () => reads }
}

describe("a written archive", () => {
    it("answers every tile it was given, and nothing for the rest", async () => {
        const { archive } = await written([[0, 0, 0, Uint8Array.of(1)], [3, 2, 5, Uint8Array.of(2, 2)], [8, 77, 95, Uint8Array.of(3)]])
        expect([...(await archive.tile(0, 0, 0))!]).toEqual([1])
        expect([...(await archive.tile(3, 2, 5))!]).toEqual([2, 2])
        expect([...(await archive.tile(8, 77, 95))!]).toEqual([3])
        expect(await archive.tile(3, 2, 4)).toBeNull()
        expect((await archive.header()).maxZoom).toBe(8)
    })

    it("stores a repeated tile once", async () => {
        const sea = new Uint8Array(5000).map((_, i) => (i * 7) % 251)
        const tiles = Array.from({ length: 64 }, (_, i) => [3, i % 8, Math.floor(i / 8), sea] as const)
        const { archive, whole } = await written(tiles)
        expect(whole.length).toBeLessThan(6000)
        expect([...(await archive.tile(3, 7, 7))!]).toEqual([...sea])
    })

    it("splits a directory too long for the first read into leaves", async () => {
        const tiles = Array.from({ length: 65536 }, (_, i) => [8, i % 256, Math.floor(i / 256), new Uint8Array(1 + (i * 7919) % 97).map((_, j) => (i * 31 + j * j * 17 + (i >> 8)) % 256)] as const)
        const { archive } = await written(tiles)
        expect((await archive.header()).leafLength).toBeGreaterThan(0)
        for (const i of [0, 1, 777, 40000, 65535]) expect([...(await archive.tile(8, i % 256, Math.floor(i / 256)))!], String(i)).toEqual([...tiles[i][3]])
    }, 30000)

    it("leaves no half-written file behind when it is abandoned, and refuses tiles out of order", async () => {
        const writer = new PmtilesWriter(join(folder, "map.pmtiles"))
        await writer.add(9, Uint8Array.of(1))
        await expect(writer.add(3, Uint8Array.of(1))).rejects.toThrow("in order")
        expect(existsSync(join(folder, "map.pmtiles"))).toBe(false)
        await writer.abandon()
        expect(readdirSync(folder)).toEqual([])
    })
})

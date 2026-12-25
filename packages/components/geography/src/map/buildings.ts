import earcut from "earcut"

import type { Footprint } from "./features"
import { tileRingArea } from "./mvt"

/** Every building of a tile as one mesh, in tiles: 1 is the tile's width, x east, y up and z south from its north-west corner. */
export interface BuildingMesh {
    readonly position: Float32Array
    readonly normal: Float32Array
    /** Its building's own centre, the same at every corner, so a shader moves a building as one piece. */
    readonly centre: Float32Array
    readonly index: Uint32Array
    readonly buildings: readonly Building[]
    /** The highest roof, in metres. */
    readonly tallest: number
}

/** A building, or one part of it: parts share its middle and its seed. */
export interface Building {
    readonly x: number
    readonly z: number
    /** Metres to the roof. */
    readonly height: number
    /** 0 to 1, its own. */
    readonly seed: number
    readonly outline: Float32Array
    /** `outline`, then the courts cut out of it. */
    readonly rings: readonly Float32Array[]
    /** Its corners in the mesh, from the first to before the last, and its triangles in `index`. */
    readonly corners: readonly [from: number, to: number]
    readonly triangles: readonly [from: number, to: number]
}

function centroid(ring: Float32Array): [number, number] {
    // Around the first corner: outlines are tiny beside their coordinates.
    const ox = ring[0]
    const oy = ring[1]
    let x = 0
    let y = 0
    let area = 0
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
        const ax = ring[j] - ox, ay = ring[j + 1] - oy, bx = ring[i] - ox, by = ring[i + 1] - oy
        const cross = ax * by - bx * ay
        x += (ax + bx) * cross
        y += (ay + by) * cross
        area += cross
    }
    return area === 0 ? [ox, oy] : [ox + x / (3 * area), oy + y / (3 * area)]
}

function seedOf(id: number): number {
    const s = Math.sin(id * 12.9898) * 43758.5453
    return s - Math.floor(s)
}

function inside(rings: readonly Float32Array[], x: number, z: number): boolean {
    let within = false
    for (const ring of rings) {
        for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
            if (ring[i + 1] > z !== ring[j + 1] > z && x < ((ring[j] - ring[i]) * (z - ring[i + 1])) / (ring[j + 1] - ring[i + 1]) + ring[i]) within = !within
        }
    }
    return within
}

const GRID = 48

/** For each footprint, the largest one it stands in: a tower mapped part by part is one building. */
function wholeOf(own: readonly { readonly f: Footprint; readonly x: number; readonly z: number }[]): Int32Array {
    const whole = Int32Array.from(own.keys())
    const cells: number[][] = Array.from({ length: GRID * GRID }, () => [])
    const cell = (v: number) => Math.max(0, Math.min(GRID - 1, Math.floor(v * GRID)))
    const area = own.map(({ f }) => Math.abs(tileRingArea(f.rings[0])))
    for (const i of [...own.keys()].sort((a, b) => area[b] - area[a])) {
        const { f, x, z } = own[i]
        const within = cells[cell(z) * GRID + cell(x)].find((j) => inside(own[j].f.rings, x, z))
        if (within !== undefined) whole[i] = whole[within]
        let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity]
        for (let k = 0; k < f.rings[0].length; k += 2) {
            left = Math.min(left, f.rings[0][k])
            right = Math.max(right, f.rings[0][k])
            top = Math.min(top, f.rings[0][k + 1])
            bottom = Math.max(bottom, f.rings[0][k + 1])
        }
        for (let r = cell(top); r <= cell(bottom); r++) for (let c = cell(left); c <= cell(right); c++) cells[r * GRID + c].push(i)
    }
    return whole
}

/**
 * Raises the footprints into walls and roofs. A tile's data runs past its edges, so a building across one is in both
 * tiles: the tile holding its centre draws it. `meters` is how far the tile runs on the ground.
 */
export function buildingMesh(footprints: readonly Footprint[], meters: number): BuildingMesh {
    const own: { f: Footprint; x: number; z: number; roof: number[]; flat: number[]; holes: number[] }[] = []
    let corners = 0
    let triangles = 0
    for (const f of footprints) {
        const [x, z] = centroid(f.rings[0])
        if (x < 0 || z < 0 || x >= 1 || z >= 1) continue
        const flat: number[] = []
        const holes: number[] = []
        for (const ring of f.rings) {
            if (flat.length > 0) holes.push(flat.length / 2)
            for (let i = 0; i < ring.length; i++) flat.push(ring[i] - (i % 2 === 0 ? x : z))
        }
        const roof = earcut(flat, holes)
        if (roof.length === 0) continue
        own.push({ f, x, z, roof, flat, holes })
        corners += (flat.length / 2) * 5
        triangles += roof.length / 3 + flat.length
    }
    const wholes = wholeOf(own)
    const position = new Float32Array(corners * 3)
    const normal = new Float32Array(corners * 3)
    const centre = new Float32Array(corners * 2)
    const index = new Uint32Array(triangles * 3)
    const buildings: Building[] = []
    let v = 0
    let t = 0
    let tallest = 0
    const corner = (x: number, y: number, z: number, nx: number, ny: number, nz: number, cx: number, cz: number) => {
        position[v * 3] = x
        position[v * 3 + 1] = y
        position[v * 3 + 2] = z
        normal[v * 3] = nx
        normal[v * 3 + 1] = ny
        normal[v * 3 + 2] = nz
        centre[v * 2] = cx
        centre[v * 2 + 1] = cz
        return v++
    }
    for (const [part, { f, x: px, z: pz, roof, flat }] of own.entries()) {
        const { x, z, f: { id } } = own[wholes[part]]
        const from = v
        const first = t
        const top = f.height / meters
        const base = f.base / meters
        tallest = Math.max(tallest, f.height)
        for (let i = 0; i < flat.length; i += 2) corner(flat[i] + px, top, flat[i + 1] + pz, 0, 1, 0, x, z)
        for (let i = 0; i < roof.length; i += 3) {
            const [a, b, c] = [roof[i], roof[i + 1], roof[i + 2]]
            const up = (flat[b * 2] - flat[a * 2]) * (flat[c * 2 + 1] - flat[a * 2 + 1]) - (flat[c * 2] - flat[a * 2]) * (flat[b * 2 + 1] - flat[a * 2 + 1])
            index[t++] = from + a
            index[t++] = from + (up < 0 ? b : c)
            index[t++] = from + (up < 0 ? c : b)
        }
        for (const [r, ring] of f.rings.entries()) {
            // A hole's walls face into it, whichever way its data runs.
            const turn = tileRingArea(ring) > 0 === (r === 0) ? 1 : -1
            for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
                const ax = ring[j], az = ring[j + 1], bx = ring[i], bz = ring[i + 1]
                const length = Math.hypot(bx - ax, bz - az)
                if (length === 0) continue
                const nx = (turn * (bz - az)) / length
                const nz = (turn * (ax - bx)) / length
                const a = corner(ax, base, az, nx, 0, nz, x, z)
                corner(bx, base, bz, nx, 0, nz, x, z)
                corner(bx, top, bz, nx, 0, nz, x, z)
                corner(ax, top, az, nx, 0, nz, x, z)
                const order = turn > 0 ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3]
                for (const o of order) index[t++] = a + o
            }
        }
        buildings.push({ x, z, height: f.height, seed: seedOf(id), outline: f.rings[0], rings: f.rings, corners: [from, v], triangles: [first, t] })
    }
    return {
        position: position.subarray(0, v * 3),
        normal: normal.subarray(0, v * 3),
        centre: centre.subarray(0, v * 2),
        index: index.subarray(0, t),
        buildings,
        tallest,
    }
}

/** Where a tile's buildings stand, in a few arrays rather than thousands: `[x, z]` of each one's middle, and its rings. */
export interface Outlines {
    readonly middles: Float32Array
    /** Every ring's points, one after another. */
    readonly points: Float32Array
    /** Where each ring starts in `points`, and the end. */
    readonly rings: Uint32Array
    /** Where each building's rings start in `rings`, and the end. */
    readonly first: Uint32Array
}

export function outlinesOf({ buildings }: BuildingMesh): Outlines {
    const all = buildings.flatMap((b) => b.rings)
    const points = new Float32Array(all.reduce((sum, ring) => sum + ring.length, 0))
    const rings = new Uint32Array(all.length + 1)
    const first = new Uint32Array(buildings.length + 1)
    all.forEach((ring, i) => {
        points.set(ring, rings[i])
        rings[i + 1] = rings[i] + ring.length
    })
    buildings.forEach((b, i) => (first[i + 1] = first[i] + b.rings.length))
    return { middles: Float32Array.from(buildings.flatMap((b) => [b.x, b.z])), points, rings, first }
}

/** The middles of the buildings over a point of the tile. */
export function buildingsAt({ middles, points, rings, first }: Outlines, x: number, z: number): [x: number, z: number][] {
    const found = new Map<string, [number, number]>()
    for (let b = 0; b + 1 < first.length; b++) {
        const own: Float32Array[] = []
        for (let r = first[b]; r < first[b + 1]; r++) own.push(points.subarray(rings[r], rings[r + 1]))
        const middle: [number, number] = [middles[b * 2], middles[b * 2 + 1]]
        if (inside(own, x, z)) found.set(middle.join(), middle)
    }
    return [...found.values()]
}

/** What a building's shader needs beside its shape: the ground it stands on, its height and its seed, a corner each. */
export function buildingColors(mesh: BuildingMesh, ground: ((b: Building) => number) | null): Float32Array {
    const out = new Float32Array((mesh.position.length / 3) * 3)
    for (const b of mesh.buildings) {
        const g = ground ? ground(b) : 0
        for (let i = b.corners[0]; i < b.corners[1]; i++) {
            out[i * 3] = g
            out[i * 3 + 1] = b.height
            out[i * 3 + 2] = b.seed
        }
    }
    return out
}

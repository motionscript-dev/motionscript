import { describe, expect, it } from "vitest"

import { buildingMesh, buildingsAt, type BuildingMesh } from "../buildings"
import { heightSampler, hillshade, type HeightTile } from "../elevation"
import type { Footprint, MapFeatures } from "../features"
import { flight, toLatitude, toLongitude, toWorld } from "../mercator"
import { Terrain, groundMesh, heightTiles, modelFrame, onModel } from "../model"
import { rampOf, solidOf } from "../paint"
import { TILE_BORDER, TILE_SIDE, TILE_TEXELS, bakeGround } from "../raster"
import { geoRoutePoint, normalizeRoute, routeLine, trimLine } from "../route"
import { buildingCover, groundCover, mapCamera, project, routePaths, unproject } from "../view"

const ring = (x0: number, y0: number, x1: number, y1: number) => Float32Array.from([x0, y0, x1, y0, x1, y1, x0, y1])
const BOSTON = { longitude: -71.064, latitude: 42.3555 }

/** The triangle's own facing, against the normal its corners carry. */
function facings(mesh: { position: ArrayLike<number>; normal: ArrayLike<number>; index: ArrayLike<number> }): number[] {
    const out: number[] = []
    const at = (i: number) => [mesh.position[i * 3], mesh.position[i * 3 + 1], mesh.position[i * 3 + 2]]
    for (let t = 0; t < mesh.index.length; t += 3) {
        const [a, b, c] = [at(mesh.index[t]), at(mesh.index[t + 1]), at(mesh.index[t + 2])]
        const [u, v] = [b.map((n, i) => n - a[i]), c.map((n, i) => n - a[i])]
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
        const i = mesh.index[t]
        // A sliver's facing is all rounding.
        if (Math.hypot(...n) < 1e-6) continue
        out.push((n[0] * mesh.normal[i * 3] + n[1] * mesh.normal[i * 3 + 1] + n[2] * mesh.normal[i * 3 + 2]) / Math.hypot(...n))
    }
    return out
}

describe("the map's camera", () => {
    const view = { ...BOSTON, zoom: 14.5, bearing: 30, tilt: 50 }
    const c = mapCamera(view, 1920, 1080)

    it("puts its place in the middle, and finds the place under any point again", () => {
        const middle = project(c, BOSTON.longitude, BOSTON.latitude)
        expect(middle.x).toBeCloseTo(0, 6)
        expect(middle.y).toBeCloseTo(0, 6)
        for (const [x, y] of [[0, 0], [400, 300], [-900, -500], [700, 500]]) {
            const at = unproject(c, x, y)
            const back = project(c, at.longitude, at.latitude)
            expect(back.x).toBeCloseTo(x, 4)
            expect(back.y).toBeCloseTo(y, 4)
        }
    })

    it("turns its bearing to the top, and leans away from the viewer", () => {
        const north = project(mapCamera({ ...view, bearing: 0, tilt: 0 }, 1920, 1080), BOSTON.longitude, BOSTON.latitude + 0.01)
        expect(north.x).toBeCloseTo(0, 4)
        expect(north.y).toBeGreaterThan(0)
        const east = project(mapCamera({ ...view, bearing: 90, tilt: 0 }, 1920, 1080), BOSTON.longitude + 0.01, BOSTON.latitude)
        expect(east.y).toBeGreaterThan(0)
        expect(Math.abs(east.x)).toBeLessThan(0.05)
        const leaning = mapCamera({ ...view, bearing: 0 }, 1920, 1080)
        expect(project(leaning, BOSTON.longitude, BOSTON.latitude, 100).y).toBeGreaterThan(0)
        expect(project(leaning, BOSTON.longitude, BOSTON.latitude + 0.005).y).toBeLessThan(-project(leaning, BOSTON.longitude, BOSTON.latitude - 0.005).y)
    })

    it.each([[0, 0, 0], [4.4, 0, 0], [12, 0, 0], [15.8, 60, 200], [19, 45, 70]])("covers the whole picture at zoom %d, tilted %d", (zoom, tilt, bearing) => {
        const camera = mapCamera({ ...BOSTON, zoom, tilt, bearing }, 1920, 1080)
        const cover = groundCover(camera)
        expect(cover.length).toBeLessThan(80)
        for (let i = 0; i <= 8; i++) {
            for (let j = 0; j <= 8; j++) {
                const at = unproject(camera, (i / 8 - 0.5) * 1918, (j / 8 - 0.5) * 1078)
                const [x, y] = toWorld(at.longitude, at.latitude)
                if (y <= 0.0001 || y >= 0.9999) continue
                const found = cover.some((t) => {
                    const n = 2 ** t.z
                    const [tx, ty] = [x * n - t.x, y * n - t.y]
                    return tx - Math.round(tx - 0.5) >= -1e-6 && tx - Math.round(tx - 0.5) <= 1 + 1e-6 && ty >= -1e-6 && ty <= 1 + 1e-6
                })
                expect(found, `${i},${j}`).toBe(true)
            }
        }
    })

    it("asks for buildings only near enough to see them", () => {
        expect(buildingCover(mapCamera({ ...view, zoom: 11, tilt: 0 }, 1920, 1080), 14)).toEqual([])
        expect(buildingCover(c, 14).length).toBeGreaterThan(0)
    })

    it("draws nothing for a box with no size", () => {
        expect(groundCover(mapCamera(view, 0, 0))).toEqual([])
    })

    it("breaks a line where it passes behind the lens", () => {
        const line = routeLine([[BOSTON.longitude, BOSTON.latitude - 5], [BOSTON.longitude, BOSTON.latitude + 0.01], [BOSTON.longitude + 0.01, BOSTON.latitude]])
        const path = routePaths(mapCamera({ ...view, bearing: 0 }, 1920, 1080), line)
        expect(path).toMatch(/^M[-\d. ]+(L[-\d. ]+)+$/)
        expect(path).not.toContain("NaN")
    })
})

describe("a flight", () => {
    const from = { longitude: -74, latitude: 40.7, zoom: 13 }
    const to = { longitude: 139.7, latitude: 35.7, zoom: 14 }

    it("starts and lands exactly where it was told, and climbs between", () => {
        const at = flight(from, to, 1920)
        expect(at(0)).toEqual(from)
        expect(at(1)).toMatchObject({ latitude: 35.7, zoom: 14 })
        expect(at(0.5).zoom).toBeLessThan(5)
    })

    it("goes the shorter way round the world", () => {
        // New York to Tokyo is west, over the date line.
        expect(flight(from, to, 1920)(1).longitude).toBeCloseTo(139.7 - 360)
    })

    it("only zooms when it goes nowhere", () => {
        const at = flight(from, { ...from, zoom: 5 }, 1920)
        expect(at(0.5).zoom).toBeCloseTo(9)
        expect(at(0.5).longitude).toBeCloseTo(-74)
    })
})

describe("a route", () => {
    it("reads pairs and GeoJSON, and skips a place not finished yet", () => {
        const places = [[1, 2], [3, 4]]
        expect(normalizeRoute([[1, 2], [], [3, 4], [5]])).toEqual(places)
        expect(normalizeRoute({ type: "LineString", coordinates: places })).toEqual(places)
        expect(normalizeRoute({ type: "Feature", geometry: { type: "LineString", coordinates: places } })).toEqual(places)
        expect(normalizeRoute(null)).toEqual([])
    })

    it("bends a long leg with the Earth, over the date line rather than back across the map", () => {
        const line = routeLine([[-74, 40.7], [139.7, 35.7]])
        expect(line.length).toBeGreaterThan(50)
        expect(Math.min(...line.map(([, y]) => toLatitude(y)).map((v) => -v))).toBeLessThan(-65)
        for (let i = 1; i < line.length; i++) expect(Math.abs(line[i][0] - line[i - 1][0])).toBeLessThan(0.2)
    })

    it("trims to a stretch of its length", () => {
        const line = [[0, 0], [0.1, 0], [0.1, 0.3]] as const
        expect(trimLine(line, 0, 1)).toEqual(line)
        expect(trimLine(line, 0.5, 0.5)).toEqual([])
        const [a, b] = trimLine(line, 0.125, 0.25)
        expect(a[0]).toBeCloseTo(0.05)
        expect(b[0]).toBeCloseTo(0.1)
    })

    it("says where its end is, for a marker to ride", () => {
        const [longitude, latitude] = geoRoutePoint([[0, 0], [1, 0]], 0.5)!
        expect(longitude).toBeCloseTo(0.5)
        expect(latitude).toBeCloseTo(0)
        expect(geoRoutePoint([], 0.5)).toBeNull()
    })
})

describe("the ground's picture", () => {
    const features: MapFeatures = { water: [[ring(0, 0, 0.5, 1)]], sea: [], park: [], roads: [{ kind: "street", link: false, lines: [Float32Array.from([0, 0.5, 1, 0.5])] }, { kind: "motorway", link: false, lines: [] }], boundaries: [] }
    const { paint, borders } = bakeGround(features, { x: 0, y: 0, size: 1 }, () => 10, 1.6)
    const at = (x: number, y: number) => [...paint.subarray((y * TILE_SIDE + x) * 4, (y * TILE_SIDE + x) * 4 + 4)]

    it("says how far each texel is from an edge: full inside, half on it, none outside", () => {
        const y = TILE_BORDER + TILE_TEXELS / 4
        const edge = TILE_BORDER + TILE_TEXELS / 2
        expect(at(edge - 40, y)[0]).toBe(255)
        expect(at(edge + 40, y)[0]).toBe(0)
        expect((at(edge - 1, y)[0] + at(edge, y)[0]) / 2).toBeCloseTo(127.5, -1)
    })

    it("draws a road as wide as it is told", () => {
        const x = TILE_SIDE - 40
        const inside = Array.from({ length: TILE_SIDE }, (_, y) => at(x, y)[2]).filter((v) => v > 127).length
        expect(inside).toBeGreaterThanOrEqual(9)
        expect(inside).toBeLessThanOrEqual(11)
    })

    it("leaves borders out where there are none", () => {
        expect(borders).toBeNull()
    })
})

describe("a tile's buildings", () => {
    const footprint = (rings: Float32Array[], height: number, id = 1, base = 0): Footprint => ({ rings, height, base, id })

    it("raises walls and roofs that all face out, courts included", () => {
        const court = ring(0.45, 0.45, 0.55, 0.55)
        for (const outer of [ring(0.4, 0.4, 0.6, 0.6), Float32Array.from([0.4, 0.4, 0.4, 0.6, 0.6, 0.6, 0.6, 0.4])]) {
            const mesh = buildingMesh([footprint([outer, court], 30)], 1000)
            expect(facings(mesh).every((f) => f > 0.99)).toBe(true)
            expect(mesh.tallest).toBe(30)
            expect(Math.max(...mesh.position.filter((_, i) => i % 3 === 1))).toBeCloseTo(0.03)
        }
    })

    it("draws one across the edge in the tile holding its middle, and not in the next", () => {
        expect(buildingMesh([footprint([ring(0.95, 0.5, 1.01, 0.6)], 10)], 1000).buildings).toHaveLength(1)
        expect(buildingMesh([footprint([ring(-0.05, 0.5, 0.01, 0.6)], 10)], 1000).buildings).toHaveLength(0)
    })

    it("holds the parts of a tower together, and keeps a neighbour apart", () => {
        const mesh: BuildingMesh = buildingMesh([
            footprint([ring(0.48, 0.48, 0.5, 0.5)], 200, 3, 100),
            footprint([ring(0.4, 0.4, 0.6, 0.6)], 100, 1),
            footprint([ring(0.6, 0.4, 0.8, 0.6)], 50, 2),
        ], 1000)
        expect(new Set(mesh.buildings.map((b) => `${b.x.toFixed(3)} ${b.seed}`)).size).toBe(2)
        expect(buildingsAt(mesh, 0.49, 0.49)).toHaveLength(1)
        expect(buildingsAt(mesh, 0.7, 0.5)).toHaveLength(1)
        expect(buildingsAt(mesh, 0.1, 0.1)).toEqual([])
    })
})

describe("terrain", () => {
    const slope: HeightTile = { size: 4, data: Float32Array.from({ length: 16 }, (_, i) => (i % 4) * 100) }

    it("filters between samples, and across the edge into the next tile", () => {
        const at = heightSampler(1, (key) => (key === "1/0/0" ? slope : { size: 4, data: new Float32Array(16).fill(400) }))
        expect(at(0.1875, 0.2)).toBeCloseTo(100)
        expect(at(0.25, 0.2)).toBeCloseTo(150)
        expect(at(0.5, 0.2)).toBeCloseTo(350)
    })

    it("lights a slope that faces north-west and shades one that faces away", () => {
        const shade = (toward: number) => hillshade((x, y) => 1e6 + toward * (x + y) * 1e6, 5, 10, 10, 100000, 8)[36]
        expect(shade(0)).toBe(128)
        expect(shade(1)).toBeGreaterThan(150)
        expect(shade(-1)).toBeLessThan(110)
    })

    const hills = new Map<string, HeightTile>()
    const hill = (key: string): HeightTile => {
        const known = hills.get(key)
        if (known) return known
        const [z, x, y] = key.split("/").map(Number)
        const [cx, cy] = toWorld(7.6586, 45.9764)
        const tile = { size: 64, data: Float32Array.from({ length: 4096 }, (_, i) => {
            const [u, v] = [(x + ((i % 64) + 0.5) / 64) / 2 ** z - cx, (y + (Math.floor(i / 64) + 0.5) / 64) / 2 ** z - cy]
            return 1500 + 3000 * Math.exp(-(u * u + v * v) * 4e8)
        }) }
        hills.set(key, tile)
        return tile
    }

    it.each(["square", "circle"] as const)("models a %s of ground that faces up, cut clean at the edge, its walls facing out", (shape) => {
        const f = modelFrame({ longitude: 7.6586, latitude: 45.9764, span: 14, width: 10, shape }, true)
        const terrain = new Terrain(f, hill)
        expect(heightTiles(f).length).toBeLessThanOrEqual(64)
        const meshes = f.tiles.map((t) => groundMesh(f, terrain, t, 0.3))
        let area = 0
        for (const { ground, wall } of meshes) {
            for (let i = 0; i < ground.position.length; i += 3) if (!onModel({ ...f, width: f.width * 1.0001 }, ground.position[i], ground.position[i + 2])) throw new Error("ground past the edge")
            for (let t = 0; t < ground.index.length; t += 3) {
                const [a, b, c] = [ground.index[t], ground.index[t + 1], ground.index[t + 2]].map((i) => [ground.position[i * 3], ground.position[i * 3 + 2]])
                const twice = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1])
                if (twice < -1e-9) throw new Error("ground facing down")
                area += twice / 2
            }
            if (wall) expect(Math.min(...facings(wall))).toBeGreaterThan(0.99)
        }
        expect(area).toBeCloseTo(shape === "square" ? 100 : 25 * Math.PI, 0)
        const [cx, cy] = toWorld(7.6586, 45.9764)
        expect(terrain.at(cx, cy) + terrain.floor).toBeCloseTo(4500, -2)
        expect(terrain.floor).toBeGreaterThan(1499)
    })

    it("encodes which way the ground faces, and nothing for a flat map", () => {
        const f = modelFrame({ longitude: 7.6586, latitude: 45.9764, span: 14, width: 10, shape: "square" }, true)
        const { pixels, side } = new Terrain(f, hill).slopes()!
        const at = (x: number, y: number) => [pixels[(y * side + x) * 4] - 128, pixels[(y * side + x) * 4 + 1] - 128]
        expect(Math.abs(at(side / 2, side / 2)[0])).toBeLessThan(30)
        expect(at(side / 2 - 80, side / 2)[0]).toBeLessThan(-40)
        expect(at(side / 2, side / 2 + 80)[1]).toBeGreaterThan(40)
        expect(new Terrain(f, null).slopes()).toBeNull()
    })
})

describe("a map's paint", () => {
    it("comes to one colour, clear when empty", () => {
        expect(solidOf([])).toEqual([0, 0, 0, 0])
        expect(solidOf([{ type: "solid", color: [1, 0, 0, 1] }, { type: "solid", color: [0, 0, 1, 1], opacity: 0.5 }] as never)).toEqual([0.5, 0, 0.5, 1])
    })

    it("hands the same ramp out for the same gradient", () => {
        const gradient = () => [{ type: "linear-gradient", colors: [[1, 1, 1, 1], [0, 0, 0, 1]], stops: [0, 1] }] as never
        expect(rampOf(gradient())).toBe(rampOf(gradient()))
    })
})

it("mercator goes there and back", () => {
    for (const [longitude, latitude] of [[-71.064, 42.3555], [139.7, -35.6], [0, 0]]) {
        const [x, y] = toWorld(longitude, latitude)
        expect(toLongitude(x)).toBeCloseTo(longitude, 9)
        expect(toLatitude(y)).toBeCloseTo(latitude, 9)
    }
})

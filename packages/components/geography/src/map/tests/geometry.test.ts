import { describe, expect, it } from "vitest"

import { buildingMesh, buildingsAt, outlinesOf, type BuildingMesh } from "../buildings"
import { heightSampler, softened, type HeightTile } from "../elevation"
import type { Footprint, MapFeatures } from "../features"
import { flight, toLatitude, toLongitude, toWorld } from "../mercator"
import { rampOf, solidOf } from "../paint"
import { TILE_BORDER, TILE_SIDE, TILE_TEXELS, bakeGround } from "../raster"
import { geoRoutePoint, normalizeRoute, routeLine, trimLine } from "../route"
import { STOREYS, buildingCover, groundCover, mapCamera, placeUnder, project, risenBy, type MapCamera } from "../camera"
import { daylight } from "../light"
import { routePaths } from "../scene"
import { CELLS } from "../bake"
import { sheet } from "../cache"

const ring = (x0: number, y0: number, x1: number, y1: number) => Float32Array.from([x0, y0, x1, y0, x1, y1, x0, y1])
const placed = (c: MapCamera, longitude: number, latitude: number, metres = 0) => project(c, ...toWorld(longitude, latitude), metres * c.meter)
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

    it.each([
        ["a city", view, [[0, 0], [400, 300], [-900, -500], [700, 500]]],
        ["the horizon near", { ...view, tilt: 85 }, [[0, 0], [400, 60], [-900, -500]]],
        ["the globe", { ...BOSTON, zoom: 2.4, bearing: 0, tilt: 0 }, [[0, 0], [150, 200], [-250, -100]]],
        ["the globe leaning", { ...BOSTON, zoom: 4, bearing: 70, tilt: 60 }, [[0, 0], [300, 100], [-500, -300]]],
        ["a globe opening", { ...BOSTON, zoom: 5.7, bearing: 20, tilt: 30 }, [[0, 0], [500, 300], [-700, -400]]],
        ["a flat world", { ...BOSTON, zoom: 2, bearing: 0, tilt: 0, globe: 0 }, [[0, 0], [500, 200], [-700, -300]]],
    ])("puts its place in the middle of %s, and finds the place under any point again", (_name, at, points) => {
        const camera = mapCamera(at, 1920, 1080)
        const middle = placed(camera, BOSTON.longitude, BOSTON.latitude)
        expect(middle.x).toBeCloseTo(0, 6)
        expect(middle.y).toBeCloseTo(0, 6)
        for (const [x, y] of points) {
            const under = placeUnder(camera, x, y)
            const back = placed(camera, under.longitude, under.latitude)
            expect(back.x).toBeCloseTo(x, 1)
            expect(back.y).toBeCloseTo(y, 1)
        }
    })

    it("turns its bearing to the top, and leans away from the viewer", () => {
        const north = placed(mapCamera({ ...view, bearing: 0, tilt: 0 }, 1920, 1080), BOSTON.longitude, BOSTON.latitude + 0.01)
        expect(north.x).toBeCloseTo(0, 4)
        expect(north.y).toBeGreaterThan(0)
        const east = placed(mapCamera({ ...view, bearing: 90, tilt: 0 }, 1920, 1080), BOSTON.longitude + 0.01, BOSTON.latitude)
        expect(east.y).toBeGreaterThan(0)
        expect(Math.abs(east.x)).toBeLessThan(0.05)
        const leaning = mapCamera({ ...view, bearing: 0 }, 1920, 1080)
        expect(placed(leaning, BOSTON.longitude, BOSTON.latitude, 100).y).toBeGreaterThan(0)
        expect(placed(leaning, BOSTON.longitude, BOSTON.latitude + 0.005).y).toBeLessThan(-placed(leaning, BOSTON.longitude, BOSTON.latitude - 0.005).y)
    })

    it("hides the far side of the globe, and none of a flat world", () => {
        const far = [BOSTON.longitude + 180, -BOSTON.latitude] as const
        expect(placed(mapCamera({ ...view, zoom: 2, tilt: 0 }, 1920, 1080), ...far).seen).toBe(false)
        expect(placed(mapCamera({ ...view, zoom: 2, tilt: 0, globe: 0 }, 1920, 1080), ...far).seen).toBe(true)
    })

    it("opens the globe without a jump", () => {
        for (let zoom = 2; zoom < 9; zoom += 0.05) {
            const at = (z: number) => placed(mapCamera({ ...view, zoom: z, tilt: 40 }, 1920, 1080), BOSTON.longitude + 40 / 2 ** z, BOSTON.latitude)
            expect(Math.abs(at(zoom).x - at(zoom + 0.05).x), `zoom ${zoom}`).toBeLessThan(12)
        }
    })

    it.each([[0, 0, 0], [2.4, 0, 0], [4.4, 50, 0], [5.8, 30, 40], [12, 0, 0], [15.8, 60, 200], [15.2, 74, 30], [15, 85, 20], [19, 45, 70]])(
        "covers the whole picture at zoom %d, tilted %d", (zoom, tilt, bearing) => {
            const camera = mapCamera({ ...BOSTON, zoom, tilt, bearing, haze: 0.35 }, 1920, 1080)
            const cover = groundCover(camera)
            expect(cover.length).toBeLessThan(130)
            for (let i = 0; i <= 8; i++) {
                for (let j = 0; j <= 8; j++) {
                    const [px, py] = [(i / 8 - 0.5) * 1918, (j / 8 - 0.5) * 1078]
                    const at = placeUnder(camera, px, py)
                    const [x, y] = toWorld(at.longitude, at.latitude)
                    const lands = project(camera, x, y, 0)
                    // Sky, space, and what the haze hides.
                    if (Math.hypot(lands.x - px, lands.y - py) > 1 || lands.away > camera.reach * 0.95 || y <= 0.0001 || y >= 0.9999) continue
                    const found = cover.some((t) => {
                        const n = 2 ** t.z
                        const [tx, ty] = [x * n - t.x, y * n - t.y]
                        const turned = tx - Math.round((tx - 0.5) / n) * n
                        return turned >= -1e-6 && turned <= 1 + 1e-6 && ty >= -1e-6 && ty <= 1 + 1e-6
                    })
                    expect(found, `${i},${j}`).toBe(true)
                }
            }
        })

    it("asks for buildings only near enough to see them, far ones by their towers alone", () => {
        expect(buildingCover(mapCamera({ ...view, zoom: 10, tilt: 0 }, 1920, 1080), 14)).toEqual([])
        const cover = buildingCover(mapCamera({ ...view, zoom: 15.2, tilt: 78 }, 1920, 1080), 14)
        expect(cover[0].storeys).toBe(0)
        expect(cover.at(-1)!.storeys).toBeGreaterThan(0)
        expect(risenBy(200)).toBeLessThan(risenBy(STOREYS[1]))
    })

    it("draws nothing for a box with no size", () => {
        expect(groundCover(mapCamera(view, 0, 0))).toEqual([])
        expect(buildingCover(mapCamera(view, 0, 0), 14)).toEqual([])
    })

    it("breaks a line where it passes behind the lens, and round the back of the globe", () => {
        const line = routeLine([[BOSTON.longitude, BOSTON.latitude - 5], [BOSTON.longitude, BOSTON.latitude + 0.01], [BOSTON.longitude + 0.01, BOSTON.latitude]])
        const path = routePaths(mapCamera({ ...view, bearing: 0 }, 1920, 1080), line)
        expect(path).toMatch(/^M[-\d. ]+(L[-\d. ]+)+$/)
        expect(path).not.toContain("NaN")
        const round = mapCamera({ ...view, zoom: 2, tilt: 0 }, 1920, 1080)
        const over = routePaths(round, [[round.x, round.y], [round.x + 0.4, round.y]])
        const ends = [...over.matchAll(/[ML]([-\d.]+) /g)].map(([, x]) => Number(x))
        expect(Math.max(...ends)).toBeLessThan(round.radius * 1.2)
    })
})

describe("the light of a day", () => {
    it("runs without a jump, midnight included", () => {
        const flat = (h: number) => {
            const d = daylight(h, 42)
            return [...d.sunColor, ...d.sky, ...d.haze, ...d.zenith, d.night]
        }
        for (let h = 0; h < 24; h += 0.05) flat(h).forEach((v, i) => expect(Math.abs(v - flat(h + 0.05)[i]), `hour ${h}`).toBeLessThan(0.16))
    })

    it("moves the sun from east to west, and only out of sight", () => {
        expect(daylight(8, 42).sun[0]).toBeGreaterThan(0.3)
        expect(daylight(17, 42).sun[0]).toBeLessThan(-0.3)
        // South of the equator it crosses the north.
        expect(daylight(12, 42).sun[2]).toBeGreaterThan(0)
        expect(daylight(12, -34).sun[2]).toBeLessThan(0)
        for (let h = 0; h < 24; h += 0.05) {
            const [a, b] = [daylight(h, 42), daylight(h + 0.05, 42)]
            if (Math.hypot(...a.sun.map((v, i) => v - b.sun[i])) > 0.2) expect(Math.max(...a.sunColor), `hour ${h}`).toBeLessThan(0.05)
        }
    })

    it("leaves a paint as it is on level ground with no lighting, at any hour", () => {
        for (const h of [3, 7, 13, 18.5]) {
            const d = daylight(h, 42, 0)
            expect([...d.sunColor, ...d.sky, d.night]).toEqual([0, 0, 0, 1, 1, 1, 0])
        }
    })
})

describe("a tile's ground", () => {
    it("holds the shape of the tile above, to grow out of", () => {
        const side = CELLS + 1
        const heights = Float32Array.from({ length: side * side }, (_, i) => (i % side) ** 2)
        const { color, position } = sheet(CELLS, heights) as unknown as { color: Float32Array; position: Float32Array }
        const at = (i: number) => [position[i * 3 + 1], color[i * 3]]
        expect(at(2)).toEqual([4, 4])
        expect(at(3)).toEqual([9, 10])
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
    const features: MapFeatures = { places: [], streets: [], water: [[ring(0, 0, 0.5, 1)]], park: [], roads: [{ kind: "street", link: false, lines: [Float32Array.from([0, 0.5, 1, 0.5])] }, { kind: "motorway", link: false, lines: [] }], boundaries: [] }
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
        expect(buildingsAt(outlinesOf(mesh), 0.49, 0.49)).toHaveLength(1)
        expect(buildingsAt(outlinesOf(mesh), 0.7, 0.5)).toHaveLength(1)
        expect(buildingsAt(outlinesOf(mesh), 0.1, 0.1)).toEqual([])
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

    it("rounds the creases of enlarged ground and leaves a plain slope as it is", () => {
        const peak = softened((x) => Math.max(0, 1 - Math.abs(x)), 1)
        expect(peak(0, 0)).toBeLessThan(0.7)
        expect(softened((x, y) => 3 * x + y, 1)(4, 5)).toBeCloseTo(17)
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

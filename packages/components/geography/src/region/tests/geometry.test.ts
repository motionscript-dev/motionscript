import { geoArea } from "d3-geo"
import { describe, expect, it } from "vitest"

import {
    clearGeoGeometry,
    geoGeometry,
    lerpGeoProjection,
    type GeoBorders,
    type GeoContour,
    type GeoProjectionValue,
} from "../geometry"
import { readRegions, type GeoShape } from "../data"
import type { GeoFeature } from "../format"
import type { GeoFrame, GeoLevel } from "../selection"
import { fixture, selected } from "./fixtures"

interface Options {
    detail?: number
    borders?: GeoBorders
    frame?: GeoFrame
    level?: GeoLevel
    projection?: GeoProjectionValue
}

function draw(codes: string[], options: Options = {}) {
    return drawFeatures(selected(codes, options.level, options.frame).features, options, codes.join())
}

const shaped = (coordinates: number[][][]): GeoFeature[] => [...readRegions({ type: "Polygon", coordinates } as GeoShape, "countries/XX").features.values()]

function drawFeatures(features: GeoFeature[], { detail = 1, borders = "all", frame = "all", projection = "conic" }: Options = {}, selectionKey = "own") {
    clearGeoGeometry()
    const geometry = geoGeometry({ selectionKey, features, frame, projection, borders, detail })
    if (!geometry) throw new Error(`no geometry for ${selectionKey}`)
    return geometry
}

/** d3's reading of one stored ring on its own: the small region it encloses, or the rest of the sphere. */
function areaOf(ring: Float64Array): number {
    const coordinates: [number, number][] = []
    for (let i = 0; i < ring.length; i += 2) coordinates.push([ring[i], ring[i + 1]])
    return geoArea({ type: "Polygon", coordinates: [coordinates] })
}

const points = (contours: { points: Float32Array }[]) => contours.reduce((n, c) => n + c.points.length / 2, 0)

describe("GeoRegion geometry", () => {
    it("gives a border two files share the same arc id in both", () => {
        const [fr, de] = [fixture("countries/FR"), fixture("countries/DE")]
        const keys = (file: typeof fr) =>
            new Set(
                [...file.features.values()].flatMap((f) => f.polygons.flatMap((p) => p.rings.flat().map((r) => r.arc.key)))
            )
        const deKeys = keys(de)
        expect([...keys(fr)].filter((key) => deKeys.has(key)).length).toBeGreaterThan(0)
    })

    it("strokes a shared border once, and leaves it out of an outline", () => {
        const together = draw(["FR", "DE"])
        const outline = draw(["FR", "DE"], { borders: "outline" })
        expect(outline.lineLength).toBeLessThan(together.lineLength)
        expect(points(outline.lines)).toBeLessThan(points(together.lines))
    })

    it("keeps more of the outline as detail rises", () => {
        const counts = [0, 0.25, 0.5, 0.75, 1].map((detail) => points(draw(["FR"], { detail }).fills))
        for (let i = 1; i < counts.length; i++) expect(counts[i]).toBeGreaterThanOrEqual(counts[i - 1])
        expect(counts[0]).toBeLessThan(counts[4] / 10)
    })

    it("never loses a region entirely, however low the detail", () => {
        const geometry = draw(["FR", "CH", "US-NV"], { detail: 0 })
        expect(geometry.fills.length).toBeGreaterThanOrEqual(3)
        for (const contour of geometry.fills) expect(contour.points.length / 2).toBeGreaterThanOrEqual(3)
    })

    it("does not move or rescale the drawing when only detail changes", () => {
        const low = draw(["FR"], { detail: 0.2 })
        const high = draw(["FR"], { detail: 1 })
        expect(low.width).toBeCloseTo(high.width, 6)
        expect(low.height).toBeCloseTo(high.height, 6)
    })

    it("frames metropolitan France without the overseas departments", () => {
        const mainland = draw(["FR"], { frame: "mainland" })
        const all = draw(["FR"], { frame: "all" })
        expect(points(mainland.fills)).toBeLessThan(points(all.fills))
        expect(mainland.width / mainland.height).toBeGreaterThan(0.7)
        expect(mainland.width / mainland.height).toBeLessThan(1.3)
    })

    it("keeps a shape across the antimeridian in one piece", () => {
        const geometry = drawFeatures(shaped([[[170, -10], [170, 10], [-170, 10], [-170, -10], [170, -10]]]), { projection: "equirectangular" })
        expect(geometry.width).toBeCloseTo(1, 1)
        expect(geometry.height).toBeCloseTo(1, 1)
    })

    it("reads a counter-clockwise ring, as GeoJSON writes it, as the small region it encloses", () => {
        // The same box as the dateline test, wound both ways: d3 reads a clockwise exterior as the
        // inside, so a counter-clockwise one used to fill the rest of the sphere.
        const clockwise = [[170, -10], [170, 10], [-170, 10], [-170, -10], [170, -10]]
        const cw = drawFeatures(shaped([clockwise]), { projection: "equirectangular" })
        const ccw = drawFeatures(shaped([[...clockwise].reverse()]), { projection: "equirectangular" })
        expect(ccw.width).toBeCloseTo(cw.width, 6)
        expect(ccw.height).toBeCloseTo(cw.height, 6)
        expect(points(ccw.fills)).toBe(points(cw.fills))
    })

    it("keeps a hole a hole whichever way it is wound", () => {
        const outer = [[-20, -20], [-20, 20], [20, 20], [20, -20], [-20, -20]]
        const hole = [[-5, -5], [5, -5], [5, 5], [-5, 5], [-5, -5]]
        const a = shaped([[...outer].reverse(), hole])[0]!.polygons[0]!
        const b = shaped([outer, [...hole].reverse()])[0]!.polygons[0]!
        // Every ring is stored so that d3 reads the exterior as the small region and the hole as its complement.
        for (const polygon of [a, b]) {
            const [exterior, inner] = polygon.rings.map((rings) => areaOf(rings[0].arc.points))
            expect(exterior).toBeLessThan(2 * Math.PI)
            expect(inner).toBeGreaterThan(2 * Math.PI)
        }
    })

    it("draws the lines between neighbouring states only when borders is all", () => {
        const codes = ["US-CA", "US-NV", "US-OR"]
        expect(selected(codes, "state", "mainland").features.map((f) => f.code)).toEqual(codes)
        expect(draw(codes).lineLength).toBeGreaterThan(draw(codes, { borders: "outline" }).lineLength)
    })
})

/** The drawing's bounds in unit space, read off its points. */
function boundsOf(contours: readonly GeoContour[]) {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
    for (const { points } of contours) {
        for (let i = 0; i < points.length; i += 2) {
            x0 = Math.min(x0, points[i])
            x1 = Math.max(x1, points[i])
            y0 = Math.min(y0, points[i + 1])
            y1 = Math.max(y1, points[i + 1])
        }
    }
    return { x0, y0, x1, y1 }
}

describe("GeoRegion projection tween", () => {
    it("holds an end's own value at either end and blends between", () => {
        expect(lerpGeoProjection("mercator", "conic", 0)).toBe("mercator")
        expect(lerpGeoProjection("mercator", "conic", 1)).toBe("conic")
        expect(lerpGeoProjection("mercator", "conic", 0.25)).toEqual({ from: "mercator", to: "conic", t: 0.25 })
        expect(lerpGeoProjection("conic", "conic", 0.5)).toBe("conic")
        // Interrupted part way, a tween starts from the nearer end.
        expect(lerpGeoProjection({ from: "mercator", to: "conic", t: 0.8 }, "orthographic", 0.5)).toEqual({
            from: "conic",
            to: "orthographic",
            t: 0.5,
        })
    })

    it.each([
        ["mercator", "conic"],
        ["conic", "equirectangular"],
        ["mercator", "orthographic"],
    ] as const)("starts and ends on each projection's own drawing, %s to %s", (from, to) => {
        for (const [t, end] of [[0.001, from], [0.999, to]] as const) {
            const blend = boundsOf(draw(["FR", "DE"], { projection: { from, to, t } }).fills)
            const own = boundsOf(draw(["FR", "DE"], { projection: end }).fills)
            for (const side of ["x0", "y0", "x1", "y1"] as const) expect(Math.abs(blend[side] - own[side])).toBeLessThan(0.005)
        }
    })

    it("moves the extent smoothly from one end's to the other's", () => {
        const at = (t: number) => draw(["US-CA", "US-NV"], { level: "state", projection: { from: "mercator", to: "conic", t } })
        const a = draw(["US-CA", "US-NV"], { level: "state", projection: "mercator" })
        const b = draw(["US-CA", "US-NV"], { level: "state", projection: "conic" })
        const half = at(0.5)
        expect(half.width).toBeCloseTo((a.width + b.width) / 2, 6)
        expect(half.height).toBeCloseTo((a.height + b.height) / 2, 6)
        for (const contour of half.fills) expect(contour.points.every(Number.isFinite)).toBe(true)
    })
})

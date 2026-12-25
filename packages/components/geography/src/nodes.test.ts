import { describe, expect, it } from "vitest"
import { fillOps, Registry } from "@motionscript/sdk"
import { withTheme } from "@motionscript/core"

import { GeoBorder } from "./border"
import { GeoGlobe, GeoGlobe3d } from "./globe"
import { GeoMap, GeoMap3d } from "./map"
import { NODES } from "./nodes"

const GLOBE_PROPS = ["fill", "land", "coast", "graticule", "longitude", "latitude", "highlight", "highlightFill", "shading", "farSide", "start", "end"]
const GLOBE_COMMANDS = ["turnTo", "spin", "fillTo", "progressTo", "landTo", "coastTo", "graticuleTo", "highlightFillTo"]
const MAP_PROPS = ["fill", "longitude", "latitude", "water", "park", "road", "highway", "building", "rise", "relief", "highlight", "highlightFill", "route", "routeStroke", "start", "end"]
const MAP_COMMANDS = ["fillTo", "waterTo", "parkTo", "roadTo", "highwayTo", "buildingTo", "highlightFillTo", "routeStrokeTo", "riseTo", "reliefTo", "progressTo"]

describe("the geo package's node types", () => {
    const registry = new Registry({ nodes: NODES })

    it("registers each component under its document key", () => {
        expect(registry.node("geoBorder")?.ctor).toBe(GeoBorder.node)
        expect(registry.node("geoGlobe")?.ctor).toBe(GeoGlobe.node)
        expect(registry.node("geoGlobe3d")?.ctor).toBe(GeoGlobe3d.node)
        expect(registry.node("geoMap")?.ctor).toBe(GeoMap.node)
        expect(registry.node("geoMap3d")?.ctor).toBe(GeoMap3d.node)
        expect(registry.hasNode("globe")).toBe(false)
    })

    it("describes GeoBorder's own props for an editor", () => {
        const props = registry.describe("geoBorder")?.properties ?? {}
        expect(Object.keys(props)).toEqual(expect.arrayContaining(["iso", "level", "detail", "projection", "frame", "borders"]))
    })

    it("tweens GeoBorder's projection with projectTo, listing the projections as its options", () => {
        expect([...(registry.node("geoBorder")?.commands.keys() ?? [])]).toContain("projectTo")
        const projection = registry.describe("geoBorder")?.properties?.projection as { options?: readonly string[] } | undefined
        expect(projection?.options).toEqual(["conic", "mercator", "equirectangular", "orthographic"])
    })

    it("describes GeoGlobe's paints, angle and commands, its rim, and no overlay", () => {
        const props = Object.keys(registry.describe("geoGlobe")?.properties ?? {})
        expect(props).toEqual(expect.arrayContaining([...GLOBE_PROPS, "stroke"]))
        expect(props).not.toContain("overlay")
        expect([...(registry.node("geoGlobe")?.commands.keys() ?? [])]).toEqual(expect.arrayContaining(GLOBE_COMMANDS))
    })

    it("describes GeoGlobe3d as a 3D node with the same globe, a radius and no rim", () => {
        const described = registry.describe("geoGlobe3d")
        expect(described?.dimension).toBe("3d")
        const props = Object.keys(described?.properties ?? {})
        expect(props).toEqual(expect.arrayContaining([...GLOBE_PROPS, "radius", "x", "rotationX"]))
        expect(props).not.toContain("stroke")
        expect([...(registry.node("geoGlobe3d")?.commands.keys() ?? [])]).toEqual(expect.arrayContaining(GLOBE_COMMANDS))
    })

    it("leaves a shadow of GeoGlobe3d only where it is lit", () => {
        expect(new GeoGlobe3d.node().shadow).toBe(false)
        expect(new GeoGlobe3d.node({ shading: "lit" }).shadow).toBe(true)
        expect(new GeoGlobe3d.node({ shadow: "cast" }).shadow).toBe("cast")
    })

    it("describes GeoMap's paints, camera and commands, and a flight's stops as an editor offers them", () => {
        const described = registry.describe("geoMap")
        expect(described?.dimension).toBe("2d")
        expect(Object.keys(described?.properties ?? {})).toEqual(expect.arrayContaining([...MAP_PROPS, "border", "zoom", "bearing", "tilt", "stroke", "cornerRadius"]))
        expect(Object.keys(described?.properties ?? {})).not.toContain("trees")
        expect([...(registry.node("geoMap")?.commands.keys() ?? [])]).toEqual(expect.arrayContaining([...MAP_COMMANDS, "borderTo", "flyTo"]))
        const flight = registry.node("geoMap")?.commands.get("flyTo") as unknown as { args: readonly { key: string }[] }
        expect(flight.args.map(({ key }) => key)).toEqual(["longitude", "latitude", "zoom", "bearing", "tilt"])
    })

    it("describes GeoMap3d as a 3D node with the same map, a size, and no camera of its own", () => {
        const described = registry.describe("geoMap3d")
        expect(described?.dimension).toBe("3d")
        const props = Object.keys(described?.properties ?? {})
        expect(props).toEqual(expect.arrayContaining([...MAP_PROPS, "span", "width", "shape", "trees", "base", "x", "rotationY"]))
        for (const absent of ["zoom", "tilt", "bearing", "border", "stroke"]) expect(props, absent).not.toContain(absent)
        expect([...(registry.node("geoMap3d")?.commands.keys() ?? [])]).toEqual(expect.arrayContaining([...MAP_COMMANDS, "treesTo", "baseTo"]))
    })

    it("gives every node a finish", () => {
        for (const type of ["geoBorder", "geoGlobe", "geoGlobe3d", "geoMap", "geoMap3d"]) expect(registry.describe(type)?.properties, type).toHaveProperty("finish")
    })

    it("highlights in the theme's accent, else its own vermilion", () => {
        const highlight = () => (new GeoGlobe.node({} as never) as unknown as { highlightFill: unknown }).highlightFill
        expect(withTheme({ colors: { accent: "#00ff00" } }, highlight)).toEqual(fillOps.resolve("#00ff00"))
        expect(highlight()).toEqual(fillOps.resolve("#e4572e"))
    })
})

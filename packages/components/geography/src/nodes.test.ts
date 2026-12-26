import { describe, expect, it } from "vitest"
import { fillOps, Registry } from "@motionscript/sdk"
import { withTheme } from "@motionscript/core"

import { GeoRegion } from "./region"
import { GeoGlobe } from "./globe"
import { NODES } from "./nodes"

const GLOBE_PROPS = ["fill", "land", "coast", "graticule", "longitude", "latitude", "highlight", "highlightFill", "shading", "farSide", "start", "end"]
const GLOBE_COMMANDS = ["turnTo", "spin", "fillTo", "progressTo", "landTo", "coastTo", "graticuleTo", "highlightFillTo"]

describe("the geo package's node types", () => {
    const registry = new Registry({ nodes: NODES })

    it("registers each component under its document key", () => {
        expect(registry.node("geoRegion")?.ctor).toBe(GeoRegion.node)
        expect(registry.node("geoGlobe")?.ctor).toBe(GeoGlobe.node)
        expect(registry.hasNode("globe")).toBe(false)
    })

    it("describes GeoRegion's own props for an editor", () => {
        const props = registry.describe("geoRegion")?.properties ?? {}
        expect(Object.keys(props)).toEqual(expect.arrayContaining(["iso", "level", "detail", "projection", "frame", "borders"]))
    })

    it("tweens GeoRegion's projection with projectTo, listing the projections as its options", () => {
        expect([...(registry.node("geoRegion")?.commands.keys() ?? [])]).toContain("projectTo")
        const projection = registry.describe("geoRegion")?.properties?.projection as { options?: readonly string[] } | undefined
        expect(projection?.options).toEqual(["conic", "mercator", "equirectangular", "orthographic"])
    })

    it("describes GeoGlobe's paints, angle and commands, its rim, and no overlay", () => {
        const props = Object.keys(registry.describe("geoGlobe")?.properties ?? {})
        expect(props).toEqual(expect.arrayContaining([...GLOBE_PROPS, "stroke"]))
        expect(props).not.toContain("overlay")
        expect([...(registry.node("geoGlobe")?.commands.keys() ?? [])]).toEqual(expect.arrayContaining(GLOBE_COMMANDS))
    })

    it("gives every node a finish", () => {
        for (const type of ["geoRegion", "geoGlobe"]) expect(registry.describe(type)?.properties, type).toHaveProperty("finish")
    })

    it("highlights in the theme's accent, else its own vermilion", () => {
        const highlight = () => (new GeoGlobe.node({} as never) as unknown as { highlightFill: unknown }).highlightFill
        expect(withTheme({ colors: { accent: "#00ff00" } }, highlight)).toEqual(fillOps.resolve("#00ff00"))
        expect(highlight()).toEqual(fillOps.resolve("#e4572e"))
    })
})

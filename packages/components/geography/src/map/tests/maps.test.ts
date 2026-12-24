import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { Canvas2D, ContextMap, Registry, type CommandSpec, type CompositionDocument, type NodeConstructor } from "@motionscript/sdk"
import { AssetDeclaration, ClipTimeline, ManifestAssetCatalog, NullRenderContext, sampleTree } from "@motionscript/core"

import { NODES } from "../../nodes"
import { clearGeoTiles, mapGround } from "../cache"
import { GeoMap } from "../geo-map"
import { GeoMap3d } from "../geo-map3d"
import { geoTiles } from "../tiles"
import { box, mvt, png, terrarium } from "./make"

const catalog = new ManifestAssetCatalog({ image: {}, video: {}, audio: {}, font: {} })
const VIEWPORT = { width: 800, height: 600 }
const PLACE = { longitude: 7.6586, latitude: 45.9764 }
const LINEAR = { kind: "linear" } as const

const ground = mvt({
    water: [{ type: 3, parts: [box(0, 0, 900, 4096)], properties: { class: "lake" } }],
    transportation: [{ type: 2, parts: [[[0, 2000], [4096, 2000]]], properties: { class: "minor" } }],
    building: [{ type: 3, id: 4, parts: [box(1800, 1800, 2200, 2200)], properties: { render_height: 60 } }],
})

beforeEach(() => {
    geoTiles.reset()
    clearGeoTiles()
})
afterEach(() => geoTiles.reset())

const useTiles = () => geoTiles.use({
    map: { maxZoom: 14, tile: async () => ground },
    terrain: { maxZoom: 12, tile: async () => png(16, 16, (x, y) => terrarium(1000 + 40 * x + 10 * y)) },
})

type Component = typeof GeoMap | typeof GeoMap3d

/** Beside what it asks a renderer to compile, which is for the renderer's own tests. */
function loaders(component: Component, props: Record<string, unknown>) {
    const scope = new AssetDeclaration(catalog)
    new component.node(props as never).declareAssets(scope)
    return [...scope.declarations.values()].flatMap((d) => (d.type === "loader" && !d.key.startsWith("look3d:") ? [d] : []))
}

const kinds = (list: readonly { key: string }[]) => [...new Set(list.map(({ key }) => key.split(":")[1]))].sort()

describe("what a map loads", () => {
    it("is nothing before any tiles are registered", () => {
        expect(loaders(GeoMap, { width: 800, height: 600 })).toEqual([])
        expect(loaders(GeoMap3d, {})).toEqual([])
    })

    it("is the ground, its relief and, close by, the buildings", () => {
        useTiles()
        expect(kinds(loaders(GeoMap, { ...PLACE, width: 800, height: 600, zoom: 6 }))).toEqual(["ground", "relief"])
        expect(kinds(loaders(GeoMap, { ...PLACE, width: 800, height: 600, zoom: 15 }))).toEqual(["buildings", "ground", "relief"])
        expect(kinds(loaders(GeoMap, { ...PLACE, width: 800, height: 600, zoom: 15, building: [], relief: 0 }))).toEqual(["ground"])
        expect(kinds(loaders(GeoMap3d, { ...PLACE, span: 4 }))).toEqual(["buildings", "model", "terrain"])
        expect(kinds(loaders(GeoMap3d, { ...PLACE, span: 400 }))).toEqual(["model", "terrain"])
    })

    it("is waited for by what is kept and never by a preview, and is one loader however many maps need it", () => {
        useTiles()
        const [a] = loaders(GeoMap, { ...PLACE, width: 800, height: 600 })
        const [b] = loaders(GeoMap, { ...PLACE, width: 800, height: 600, water: "#ff0000" })
        expect(a.gate).toBe("export")
        expect(a.load).toBe(b.load)
    })
})

describe("a tile that cannot be loaded", () => {
    const offline = () => { throw Object.assign(new Error("no connection"), { retryable: false }) }
    const load = async (list: ReturnType<typeof loaders>) => {
        const said: { message: string; feature?: string }[] = []
        await Promise.all(list.map((d) => d.load(undefined, (issue) => said.push(issue))))
        return said
    }

    it.each(["map", "buildings", "terrain"] as const)("is reported when it is of %s, under one feature, and never rejects", async (kind) => {
        geoTiles.use({
            map: { maxZoom: 14, tile: async () => ground },
            terrain: { maxZoom: 12, tile: async () => null },
            buildings: { maxZoom: 14, tile: async () => ground },
            [kind]: { maxZoom: 14, tile: async () => offline() },
        })
        const said = await load(loaders(GeoMap, { ...PLACE, width: 400, height: 300, zoom: 15 }))
        expect(new Set(said.map((issue) => issue.feature))).toEqual(new Set(["geo:tiles"]))
        expect(said[0].message).toContain("no connection")
    })

    it("stands as the wider map where that is here, and is whole once it loads", async () => {
        let online = false
        const tile = async (z: number) => (z <= 5 || online ? ground : offline())
        geoTiles.use({ map: { maxZoom: 14, tile } })
        const list = loaders(GeoMap, { ...PLACE, width: 400, height: 300, zoom: 12, relief: 0 })
        expect((await load(list)).length).toBe(list.length)
        const key = list[0].key.split(":")[2]
        expect(mapGround.peek(key)).toBeTruthy()
        online = true
        expect(await load(list)).toEqual([])
    })

    it("is not one the set leaves out", async () => {
        geoTiles.use({ map: { maxZoom: 14, tile: async () => null } })
        expect(await load(loaders(GeoMap, { ...PLACE, width: 400, height: 300, zoom: 12 }))).toEqual([])
    })
})

async function clip(type: "geoMap" | "geoMap3d", props: Record<string, unknown>, commands: CommandSpec[] = [], child?: { type: string; props: Record<string, unknown> }) {
    await Promise.all(loaders(type === "geoMap" ? GeoMap : GeoMap3d, type === "geoMap" ? { width: 600, height: 400, ...props } : props).map((d) => d.load({} as never)))
    const registry = new Registry({ nodes: NODES as unknown as NodeConstructor[] })
    const map = type === "geoMap"
        ? [{ id: "map", type, parentId: "", layerOrder: 0, props: { width: 600, height: 400, ...props } }]
        : [{ id: "view", type: "canvas3d", parentId: "", layerOrder: 0, props: { width: 600, height: 400 } }, { id: "map", type, parentId: "view", layerOrder: 0, props }]
    const doc: CompositionDocument = {
        kind: "composition",
        nodes: [{ id: "", type: "canvas2d", parentId: null, layerOrder: 0, props: {} }, ...map, ...(child ? [{ id: "child", parentId: "map", layerOrder: 0, ...child }] : [])],
        commands,
    }
    const canvas = new Canvas2D({ id: "", ...VIEWPORT, flow: "freeform" } as never)
    const timeline = new ClipTimeline(doc, registry, canvas)
    const measurer = new NullRenderContext()
    const attach = (time: number) => canvas.attach({ assets: catalog, context: ContextMap.EMPTY, time })
    const layout = () => canvas.layout({ x: 0, y: 0, ...VIEWPORT }, measurer)
    const settle = () => {
        sampleTree(canvas)
        layout()
    }
    attach(0)
    timeline.build()
    settle()
    timeline.compile(settle)
    layout()
    return (time: number) => {
        attach(time)
        timeline.syncPresence(time)
        timeline.evaluateAt(time)
        layout()
        canvas.render(new NullRenderContext())
        return { map: timeline.liveNode("map") as unknown as Record<string, number>, child: timeline.liveNode("child") as unknown as { layoutBounds?: unknown } | undefined }
    }
}

const step = (type: string, args: Record<string, unknown>): CommandSpec => ({ id: type, type, targetId: "map", at: 0, duration: 2, args, easing: LINEAR }) as CommandSpec

describe("a map in a film", () => {
    it("flies there in one move, the shorter way round, and lands exactly", async () => {
        const at = await clip("geoMap", { longitude: -74, latitude: 40.7, zoom: 12, bearing: 350 }, [step("flyTo", { longitude: 139.7, latitude: 35.7, zoom: 15, bearing: 10, tilt: 50 })])
        expect(at(1).map.zoom).toBeLessThan(5)
        const { longitude, latitude, zoom, bearing, tilt } = at(2).map
        expect(longitude).toBeCloseTo(139.7 - 360)
        expect([latitude, zoom, tilt].map((v) => +v.toFixed(6))).toEqual([35.7, 15, 50])
        expect(bearing).toBeCloseTo(370)
    })

    it("keeps what a flight leaves out, and holds it to what a map can show", async () => {
        const at = await clip("geoMap", { ...PLACE, zoom: 12, bearing: 20, tilt: 30 }, [step("flyTo", { zoom: 99, tilt: 88 })])
        const { longitude, latitude, zoom, bearing, tilt } = at(2).map
        expect([longitude, latitude, bearing].map((v) => +v.toFixed(6))).toEqual([PLACE.longitude, PLACE.latitude, 20])
        expect([zoom, tilt]).toEqual([22, 60])
    })

    it.each(["geoMap", "geoMap3d"] as const)("draws a %s with its tiles, its route drawing on and its buildings rising", async (type) => {
        useTiles()
        const props = { ...PLACE, ...(type === "geoMap" ? { zoom: 15.2, tilt: 45 } : { span: 3, trees: "#668844", base: "#998877", shape: "circle" }), rise: 0, end: 0, highlight: [[PLACE.longitude, PLACE.latitude]], route: [[7.65, 45.97], [7.665, 45.98]] }
        const at = await clip(type, props, [step("riseTo", { rise: 1 }), step("progressTo", { start: 0, end: 1 })])
        expect(at(1).map.rise).toBeCloseTo(0.5)
        expect(at(2).map.end).toBeCloseTo(1)
    })

    it.each(["geoMap", "geoMap3d"] as const)("draws a %s with no tiles at all as plain land", async (type) => {
        const at = await clip(type, PLACE)
        expect(() => at(0)).not.toThrow()
    })

    it("draws with tiles that have not landed", async () => {
        const at = await clip("geoMap", { ...PLACE, zoom: 15 })
        useTiles()
        expect(() => at(0)).not.toThrow()
    })

    it.each(["geoMap", "geoMap3d"] as const)("takes a list with a place not finished yet on a %s", async (type) => {
        useTiles()
        const at = await clip(type, { ...PLACE, zoom: 15, span: 3, highlight: [[]], route: [[7.65, 45.97], [], [7.665]] })
        expect(() => at(0)).not.toThrow()
    })
})

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { Canvas2D, Canvas3D, ContextMap, Mat, type Graphics2D, type GraphicsOp, type RenderContext2D } from "@motionscript/sdk"
import { AssetDeclaration, CanvasRenderContext2D, ManifestAssetCatalog, NullRenderContext } from "@motionscript/core"

import { GeoBorder } from "../border"
import { countryFileKey, loadGeoFile } from "../border/loader"
import { geoRegistry } from "../border/registry"
import { fixtureSource } from "../border/tests/fixture-source"
import { GeoGlobe } from "../globe"
import { globeSurface } from "../globe/scene"
import { GeoMap, GeoMap3d } from "../map"
import { clearGeoTiles } from "../map/cache"
import { mapPrograms } from "../map/shaders"
import { box, mvt, png, terrarium } from "../map/tests/make"
import { geoTiles } from "../map/tiles"

const SOURCE = "fn finish(f: Finish) -> vec4f { return vec4f(f.color, 1.0); }"
const finish = { source: SOURCE }
const assets = new ManifestAssetCatalog({ image: {}, video: {}, audio: {}, font: {} })
const attach = <T extends { attach(to: never): unknown }>(node: T): T => {
    node.attach({ assets, context: ContextMap.EMPTY, time: 0 } as never)
    return node
}

afterEach(() => vi.restoreAllMocks())

describe("a map's finish", () => {
    beforeEach(() => {
        geoTiles.reset()
        clearGeoTiles()
        const ground = mvt({
            water: [{ type: 3, parts: [box(0, 0, 900, 4096)], properties: { class: "lake" } }],
            park: [{ type: 3, parts: [box(2400, 0, 4096, 4096)], properties: { class: "public_park" } }],
            building: [{ type: 3, id: 4, parts: [box(1800, 1800, 2200, 2200)], properties: { render_height: 60 } }],
        })
        geoTiles.use({
            map: { maxZoom: 14, tile: async () => ground },
            terrain: { maxZoom: 12, tile: async () => png(16, 16, (x, y) => terrarium(1000 + 40 * x + 10 * y)) },
        })
    })
    afterEach(() => geoTiles.reset())

    /** The programs a map is drawn with, once its tiles have landed. */
    async function programs(component: typeof GeoMap | typeof GeoMap3d, props: Record<string, unknown>): Promise<Set<string>> {
        const node = new component.node({ longitude: 7.6586, latitude: 45.9764, width: 600, height: 400, zoom: 15, span: 3, ...props } as never)
        const scope = new AssetDeclaration(assets)
        node.declareAssets(scope)
        await Promise.all([...scope.declarations.values()].map((d) => (d.type === "loader" ? d.load({} as never) : undefined)))
        const size = { width: 600, height: 400 }
        const child = component === GeoMap3d ? new Canvas3D({ id: "view", ...size, children: [node] } as never) : node
        const canvas = new Canvas2D({ id: "", ...size, flow: "freeform", children: [child] } as never)
        attach(canvas)
        const made = vi.spyOn(Mat, "shader")
        canvas.layout({ x: 0, y: 0, ...size }, new NullRenderContext())
        canvas.render(new NullRenderContext())
        const sources = new Set(made.mock.calls.map(([source]) => source as string))
        made.mockRestore()
        return sources
    }
    const ofPlain = (source: string) => (Object.values(mapPrograms(null)) as string[]).includes(source)

    it.each([
        ["geoMap", GeoMap, {}, 2],
        ["geoMap3d", GeoMap3d, { base: "#998877" }, 3],
    ] as const)("is laid on every surface of a %s, which is unchanged without one", async (_, component, props, surfaces) => {
        const plain = await programs(component, props)
        expect(plain.size).toBe(surfaces)
        expect([...plain].every(ofPlain)).toBe(true)
        const finished = await programs(component, { ...props, finish })
        expect(finished.size).toBe(surfaces)
        expect([...finished].every((source) => source.includes(SOURCE))).toBe(true)
    }, 30_000)

    it("leaves a model's land that is more than a colour its own", async () => {
        const drawn = await programs(GeoMap3d, { finish, fill: { type: "linear-gradient", start: { x: 0, y: 1 }, end: { x: 0, y: -1 }, colors: ["#ffffff", "#000000"] } })
        expect(drawn.has(mapPrograms(null).modelGround)).toBe(true)
        expect(drawn.has(mapPrograms(finish).modelBuildings)).toBe(true)
    })

    it("writes its programs once for each finish", () => {
        expect(mapPrograms({ source: SOURCE })).toBe(mapPrograms(finish))
    })
})

describe("a globe's finish", () => {
    const surface = (props: Record<string, unknown>) =>
        globeSurface(attach(new GeoGlobe.node(props as never)) as never, { radius: 1, unit: 0.01, gap: 0.002, stage: 500 }, {} as never) as { type: string }

    it("is laid on its map, and none leaves the globe as it was", () => {
        expect(JSON.stringify(surface({ finish }))).toContain("fn finish(")
        expect(surface({}).type).toBe("basic")
        expect(surface({ shading: "lit" }).type).toBe("standard")
    })

    it("is not laid over a picture", () => {
        expect(surface({ finish, land: { type: "image", src: "earth.jpg" } }).type).toBe("basic")
    })
})

class Recorder extends CanvasRenderContext2D {
    readonly draws: GraphicsOp[][] = []
    protected drawGraphics(graphics: Graphics2D): void { this.draws.push([...graphics.ops()]) }
    measureText(text: string, fontSize: number) { return { width: text.length * fontSize * 0.6, height: fontSize } }
    unmount(): void { }
    execute(callback: () => void): void { callback() }
    screenshot(): undefined { return undefined }
    transform(): RenderContext2D { return this }
    beginBoolean(): void { }
    endBoolean(): void { }
    beginMask(): void { }
    applyMask(): void { }
    endMask(): void { }
    beginClip(): void { }
    endClip(): void { }
    beginCamera(): void { }
    endCamera(): void { }
}

describe("a region's finish", () => {
    beforeAll(async () => {
        geoRegistry.use(fixtureSource)
        await loadGeoFile(countryFileKey("FR"))
    })

    it("is what its fill is drawn in", () => {
        const fills = (props: Record<string, unknown>) => {
            const node = attach(new GeoBorder({ iso: "FR", detail: 0.3, fill: "#1d3557", ...props } as never))
            const ctx = new Recorder()
            node.layout({ x: 0, y: 0, width: 200, height: 200 }, ctx)
            ctx.execute(() => node.render(ctx))
            return JSON.stringify(ctx.draws.flat().filter((op) => op.kind === "fill"))
        }
        expect(fills({ finish })).toContain("fn finish(")
        expect(fills({})).not.toContain("fn finish(")
    })
})

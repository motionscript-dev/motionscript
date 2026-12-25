import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { Canvas2D, ContextMap, Mat, type Graphics2D, type GraphicsOp, type RenderContext2D } from "@motionscript/sdk"
import { AssetDeclaration, CanvasRenderContext2D, ManifestAssetCatalog, NullRenderContext } from "@motionscript/core"

import { GeoRegion } from "../region"
import { countryFileKey, loadGeoFile } from "../region/loader"
import { geoRegistry } from "../region/registry"
import { fixtureSource } from "../region/tests/fixture-source"
import { GeoGlobe } from "../globe"
import { globeSurface } from "../globe/scene"
import { GeoMap } from "../map"
import { clearGeoTiles } from "../map/cache"
import { mapPrograms } from "../map/map-shaders"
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
    async function programs(props: Record<string, unknown>): Promise<Set<string>> {
        const node = new GeoMap.node({ longitude: 7.6586, latitude: 45.9764, width: 600, height: 400, zoom: 15.5, tilt: 40, ...props } as never)
        const scope = new AssetDeclaration(assets)
        node.declareAssets(scope)
        await Promise.all([...scope.declarations.values()].map((d) => (d.type === "loader" ? d.load({} as never) : undefined)))
        const size = { width: 600, height: 400 }
        const canvas = new Canvas2D({ id: "", ...size, flow: "freeform", children: [node] } as never)
        attach(canvas)
        const made = vi.spyOn(Mat, "shader")
        canvas.layout({ x: 0, y: 0, ...size }, new NullRenderContext())
        canvas.render(new NullRenderContext())
        const sources = new Set(made.mock.calls.map(([source]) => source as string))
        made.mockRestore()
        return sources
    }

    it("is laid on the ground, buildings and trees, and leaves out the sky", async () => {
        const plain = await programs({})
        expect(plain).toEqual(new Set(Object.values(mapPrograms(null))))
        const finished = await programs({ finish })
        expect(finished).toEqual(new Set(Object.values(mapPrograms(finish)).filter(Boolean)))
        expect([...finished].every((source) => source.includes(SOURCE))).toBe(true)
    }, 30_000)

    it("writes its programs once for each finish", () => {
        expect(mapPrograms({ source: SOURCE })).toBe(mapPrograms(finish))
    })
})

describe("a globe's finish", () => {
    const surface = (props: Record<string, unknown>) =>
        globeSurface(attach(new GeoGlobe.node(props as never)) as never, { radius: 1, unit: 0.01, gap: 0.002, stage: 500 }, {} as never) as { type?: string; shading?: string }

    it("is laid on its map, and none leaves the globe as it was", () => {
        expect(JSON.stringify(surface({ finish }))).toContain("fn finish(")
        expect(surface({}).shading).toBe("unlit")
        expect(surface({ shading: "lit" }).shading).not.toBe("unlit")
    })

    it("is not laid over a picture", () => {
        expect(surface({ finish, land: { type: "image", src: "earth.jpg" } }).shading).toBe("unlit")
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
            const node = attach(new GeoRegion({ iso: "FR", detail: 0.3, fill: "#1d3557", ...props } as never))
            const ctx = new Recorder()
            node.layout({ x: 0, y: 0, width: 200, height: 200 }, ctx)
            ctx.execute(() => node.render(ctx))
            return JSON.stringify(ctx.draws.flat().filter((op) => op.kind === "fill"))
        }
        expect(fills({ finish })).toContain("fn finish(")
        expect(fills({})).not.toContain("fn finish(")
    })
})

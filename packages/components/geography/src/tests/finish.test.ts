import { beforeAll, describe, expect, it } from "vitest"
import { ContextMap, type Graphics2D, type GraphicsOp, type RenderContext2D } from "@motionscript/sdk"
import { CanvasRenderContext2D, ManifestAssetCatalog } from "@motionscript/core"

import { GeoRegion } from "../region"
import { countryFileKey, loadGeoFile } from "../region/loader"
import { geoRegistry } from "../region/registry"
import { fixtureSource } from "../region/tests/fixture-source"
import { GeoGlobe } from "../globe"
import { globeSurface } from "../globe/scene"

const SOURCE = "fn finish(f: Finish) -> vec4f { return vec4f(f.color, 1.0); }"
const finish = { source: SOURCE }
const assets = new ManifestAssetCatalog({ image: {}, video: {}, audio: {}, font: {} })
const attach = <T extends { attach(to: never): unknown }>(node: T): T => {
    node.attach({ assets, context: ContextMap.EMPTY, time: 0 } as never)
    return node
}

describe("a globe's finish", () => {
    const surface = (props: Record<string, unknown>) =>
        globeSurface(attach(new GeoGlobe.node(props as never)) as never, { radius: 1, unit: 0.01, gap: 0.002, stage: 500 }, {} as never) as { type?: string; lighting?: { type: string } }

    it("is laid on its map, and none leaves the globe as it was", () => {
        expect(JSON.stringify(surface({ finish }))).toContain("fn finish(")
        expect(surface({}).lighting?.type).toBe("unlit")
        expect(surface({ shading: "lit" }).lighting?.type).not.toBe("unlit")
    })

    it("is not laid over a picture", () => {
        expect(surface({ finish, land: { type: "image", src: "earth.jpg" } }).lighting?.type).toBe("unlit")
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

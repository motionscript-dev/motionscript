import { describe, expect, it } from "vitest";
import { Effects, Graphics2D, parseColor, Scene3D, withTheme } from "@motionscript/core";
import type { Node } from "../../doc";
import { WgpuRenderContext } from "../context";

const all = (root: Node): Node[] => [root, ...root.children.flatMap(all)];

/** What the backend packs after the frame was recorded must not depend on the theme in scope then. */
describe("colours the backend reads after recording", () => {
    const RED = { colors: { signal: "#ff0000" } };

    it("parses effect colours against the theme the frame was recorded in", () => {
        const ctx = new WgpuRenderContext(100, 100, () => ({ width: 0, height: 0 }));
        withTheme(RED, () => ctx.execute(() => {
            ctx.draw(new Graphics2D().rect({ width: 10, height: 10 }).fill("signal").effects(Effects.dropShadow({ color: "signal" })));
        }));
        const shadowed = all(ctx.doc.root).find((n) => n.effects?.length);
        expect((shadowed!.effects![0] as { color: unknown }).color).toEqual(parseColor("#ff0000"));
    });

    it("keeps the theme a 3D scene was recorded in for its encode", () => {
        const ctx = new WgpuRenderContext(100, 100, () => ({ width: 0, height: 0 }));
        const assets = (ctx as unknown as { assets: { scene3d(s: unknown, w: number, h: number, r: number): unknown } }).assets;
        withTheme(RED, () => ctx.execute(() => assets.scene3d(new Scene3D(), 10, 10, 1)));
        const [image] = ctx.doc.images;
        expect(image.theme3d?.colors.get("signal")).toEqual(parseColor("#ff0000"));
    });
});

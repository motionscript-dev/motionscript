import { describe, expect, it } from "vitest";
import { Graphics2D } from "@motionscript/core";
import type { Node } from "../../doc";
import { WgpuRenderContext } from "../context";

/** Every node one Graphics2D draws into a fresh doc. */
function drawn(g: Graphics2D): Node[] {
    const ctx = new WgpuRenderContext(400, 300, () => ({ width: 0, height: 0 }));
    ctx.execute(() => ctx.draw(g));
    const out: Node[] = [];
    const walk = (n: Node) => {
        out.push(n);
        n.children.forEach(walk);
    };
    walk(ctx.doc.root);
    return out;
}

const shadow = { blur: 8, offset: { x: 0, y: -4 }, fill: "black" } as never;
const rect = () => new Graphics2D().rect({ width: 40, height: 20, cornerRadius: 6 });
const cutOut = (nodes: Node[]) => nodes.find((n) => n.mask === "invertAlpha");
const casting = (nodes: Node[]) => nodes.filter((n) => n.shadows.length > 0);

describe("a box's drop shadow", () => {
    it("is cut out from inside a filled rect or ellipse, whatever the fill lets through", () => {
        for (const box of [rect(), new Graphics2D().ellipse({ width: 40, height: 20 })]) {
            const nodes = drawn(box.shadow(shadow).fill("#ffffffb3"));
            const group = cutOut(nodes)!;
            // The mask, then what shows outside it: the fill is not among them.
            expect(group.children).toHaveLength(2);
            expect(casting(nodes)).toEqual([group.children[1]]);
            expect(group.children[1].fill).toEqual({ kind: "solid", color: [0, 0, 0, 0] });
        }
    });

    it("casts its spread as the box's own outline, and nothing once shrunk away", () => {
        const [leaf] = casting(drawn(rect().shadow({ spread: 3, fill: "black" } as never).fill("red")));
        expect(leaf.shadows[0].spread).toBe(0);
        expect(casting(drawn(rect().shadow({ spread: -30, fill: "black" } as never).fill("red")))).toEqual([]);
    });

    it("stays on the fill of any other outline, and leaves an inner shadow alone", () => {
        const star = drawn(new Graphics2D().polygon({ width: 40, height: 40, sides: 5 } as never).shadow(shadow).fill("red"));
        expect(cutOut(star)).toBeUndefined();
        expect(casting(star)).toHaveLength(1);
        // No clear leaf to cast from: an inner shadow is drawn over the fill, as it was.
        const inner = drawn(rect().shadow({ blur: 4, fill: "black", inner: true } as never).fill("red"));
        expect(inner.filter((n) => n.fill?.kind === "solid" && n.fill.color[3] === 0)).toEqual([]);
    });
});

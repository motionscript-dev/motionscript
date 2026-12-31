import { describe, expect, it } from "vitest";
import { Graphics2D, MotionTrace, NullRenderContext, resolveMotionBlur, type MotionBlur, type NodeRenderState } from "@motionscript/core";
import { BLEND_LIGHT, type Node } from "../../doc";
import { WgpuRenderContext } from "../context";
import type { Smear } from "../motion";

interface Thing { id: string; x: number; rotation?: number; blur?: MotionBlur; inside?: Thing[]; opacity?: number }

const box = () => new Graphics2D().rect({ width: 40, height: 40 }).fill("#f80");
const draw = (ctx: { begin(s: NodeRenderState): void; end(): void }, things: Thing[]) => {
    for (const { id, x, rotation = 0, blur, inside } of things) {
        ctx.begin({ id, velocity: { x: 0, y: 0 }, motionBlur: resolveMotionBlur(blur) } as unknown as NodeRenderState);
        const c = ctx as unknown as WgpuRenderContext;
        c.transform({ x, y: 0, width: 40, height: 40, rotation });
        if (inside) draw(ctx, inside);
        else c.draw(box());
        ctx.end();
    }
};

/** How far a smear takes a point in a frame. */
const way = ({ field: f }: Smear, x: number, y: number) => [f[0] * x + f[1] * y + f[2], f[3] * x + f[4] * y + f[5]];

/** The groups that smear, of a frame that shows `now` after one that showed `before`. */
function smears(before: Thing[], now: Thing[], scene: MotionBlur = 360) {
    const root = (inside: Thing[]) => [{ id: "", x: 200, blur: scene, inside }];
    const trace = new MotionTrace(new NullRenderContext());
    draw(trace, root(before));
    const ctx = new WgpuRenderContext(400, 300, () => ({ width: 0, height: 0 }));
    ctx.execute(() => {
        ctx.setMotion(trace);
        draw(ctx, root(now));
    });
    const found: { smear: Smear; blend: Node["blend"] }[] = [];
    const visit = (n: Node) => {
        const [smear] = (n.effects ?? []) as unknown as Smear[];
        if (smear?.type === "motionSmear") found.push({ smear: (n.effects as unknown as Smear[]).at(-1)!, blend: n.blend });
        n.children.forEach(visit);
    };
    visit(ctx.doc.root);
    return found;
}

describe("the motion blur of a frame", () => {
    it("smears what moved, along its way", () => {
        const [only, ...rest] = smears([{ id: "a", x: 0 }, { id: "b", x: 90 }], [{ id: "a", x: 30 }, { id: "b", x: 90 }]);
        expect(rest).toEqual([]);
        expect(only.blend).toBe(BLEND_LIGHT);
        const [x, y] = way(only.smear, 100, 50);
        expect(x).toBeCloseTo(30);
        expect(y).toBeCloseTo(0);
        expect([only.smear.from, only.smear.to]).toEqual([-0.5, 0.5]);
    });

    it("smears what moves together once", () => {
        const both = smears([{ id: "a", x: 0 }, { id: "b", x: 90 }], [{ id: "a", x: 30 }, { id: "b", x: 120 }]);
        expect(both).toHaveLength(1);
        const apart = smears([{ id: "a", x: 0 }, { id: "b", x: 90 }], [{ id: "a", x: 30 }, { id: "b", x: 60 }]);
        expect(apart).toHaveLength(2);
        const inside = [{ id: "a", x: 0 }, { id: "b", x: 90 }];
        expect(smears([{ id: "g", x: 0, inside }], [{ id: "g", x: 30, inside }])).toHaveLength(1);
    });

    it("leaves alone what is new, stands still, or is always sharp", () => {
        expect(smears([], [{ id: "a", x: 30 }])).toEqual([]);
        expect(smears([{ id: "a", x: 30 }], [{ id: "a", x: 30 }])).toEqual([]);
        expect(smears([{ id: "a", x: 0 }], [{ id: "a", x: 30, blur: 0 }])).toEqual([]);
        expect(smears([{ id: "a", x: 0 }], [{ id: "a", x: 30 }], 0)).toEqual([]);
    });

    it("sits where its alignment says, and in the directions it is given", () => {
        const of = (blur: MotionBlur) => smears([{ id: "a", x: 0 }], [{ id: "a", x: 30 }], blur);
        const [{ smear }] = of({ amount: 180, alignment: "behind" });
        expect([smear.from + 0, smear.to]).toEqual([0, 0.5]);
        expect(of({ amount: 360, x: 0 })).toEqual([]);
        expect(way(of({ amount: 360, x: 0.5 })[0].smear, 0, 0)[0]).toBeCloseTo(15);
    });

    it("turns with what turns", () => {
        const [{ smear }] = smears([{ id: "a", x: 0 }], [{ id: "a", x: 0, rotation: 20 }]);
        const [a, b, , d, e] = smear.field;
        expect([a, e].every((v) => Math.abs(v) < 1e-6)).toBe(true);
        expect(b).toBeCloseTo(-d);
        expect(Math.abs(d)).toBeCloseTo((20 * Math.PI) / 180);
    });
});

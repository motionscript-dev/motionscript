import { describe, expect, it } from "vitest";
import { component3d } from "@/components/factory/component3d";
import { Types } from "@/components/factory/types";
import { Graphics3D } from "@/render3d/graphics3d";
import { Scene3D } from "@/render3d/scene3d";

const opsOf = (node: { render(scene: Scene3D): void }) => {
    const scene = new Scene3D();
    node.render(scene);
    return scene.ops().filter((op) => op.kind === "mesh" || op.kind === "instances" || op.kind === "light") as { kind: string; geometry?: unknown; transform?: { position?: unknown } }[];
};

describe("what a 3D component drew", () => {
    it("is drawn again, without its render, while the plain values it read are the same", () => {
        let runs = 0;
        const Ball = component3d({ key: "kept-ball", state: { size: Types.number(1), other: Types.number(0) }, render: (ctx, s) => { runs++; ctx.draw(new Graphics3D().sphere({ radius: s.size })); } });
        const ball = Ball({}) as any;
        const first = opsOf(ball), ran = runs, again = opsOf(ball);
        expect(runs).toBe(ran);
        expect(again[0]).toBe(first[0]);
        ball.set({ other: 3, x: 2 });
        expect(opsOf(ball)[0]).toBe(first[0]);
        ball.set({ size: 2 });
        expect(opsOf(ball)[0]).not.toBe(first[0]);
        expect(opsOf(ball)).toEqual(opsOf(Ball({ size: 2 }) as any));
        // One that moves is drawn each frame, and kept once it rests.
        runs = 0;
        for (let k = 3; k < 6; k++) { ball.set({ size: k }); opsOf(ball); }
        opsOf(ball); opsOf(ball); opsOf(ball);
        expect(runs).toBe(4);
    });

    it("is not kept where it came of the time, an object, another node or more than drawing", () => {
        const counted = (spec: object) => {
            let runs = 0;
            const { render, ...rest } = spec as { render: (ctx: any, s: any) => void };
            const node = component3d({ ...rest, key: `varies-${Math.random()}`, render: (ctx: any, s: any) => { runs++; render(ctx, s); } } as never) as any;
            const one = node({});
            // The first asks besides whether it is a camera.
            opsOf(one);
            runs = 0;
            for (let k = 0; k < 3; k++) opsOf(one);
            return runs;
        };
        const far = component3d({ key: "kept-far", state: { size: Types.number(1) } })({}) as any;
        const ball = (radius: number) => new Graphics3D().sphere({ radius });
        expect(counted({ render: (ctx: any) => ctx.draw(ball(1)) })).toBe(0);
        expect(counted({ render: (ctx: any) => ctx.draw(ball(1 + ctx.time.elapsed)) })).toBe(3);
        expect(counted({ state: { at: Types.vector2({ x: 1, y: 0 }) }, render: (ctx: any, s: any) => ctx.draw(ball(s.at.x)) })).toBe(3);
        expect(counted({ render: (ctx: any) => ctx.draw(ball(far.size)) })).toBe(3);
        expect(counted({ render: (ctx: any) => ctx.light({ type: "ambient", intensity: 1 }) })).toBe(3);
    });

    it("is what was drawn then, though more is added to the same graphics after", () => {
        const Two = component3d({ key: "kept-two", render: (ctx) => { const g = new Graphics3D().sphere({ radius: 1 }); ctx.draw(g); ctx.draw(g.sphere({ radius: 2 })); } });
        const two = Two({}) as any;
        expect(opsOf(two)).toHaveLength(3);
        expect(opsOf(two)).toHaveLength(3);
    });
});

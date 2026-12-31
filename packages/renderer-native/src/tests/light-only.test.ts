import { describe, expect, it } from "vitest";
import { Graphics3D, Lighting, Mat, Scene3D, type LightData3D, type LineStroke3D, type Material3D } from "@motionscript/core";
import { adapter, lab, most, SIZE, type Rgb } from "./lab.js";

/** Lights that are for some of a scene's objects only. */

const WHITE = Mat.lit({ fill: "#ffffff", roughness: 1 });
/** Two boards side by side, `left` and `right`, the right one in a group, and what is behind them. */
const boards = (one: ReturnType<typeof lab>, lights: LightData3D[], material: Material3D = WHITE): Scene3D => {
    const s = one.front(new Graphics3D());
    const node = (id: string, name: string | undefined, draw: () => void) => { s.begin({ id, name, transform: {} }); draw(); s.end(); };
    node("a", "left", () => s.draw(new Graphics3D().plane({ width: 0.8, height: 1.6, position: [-0.45, 0, 0], material })));
    node("b", "group", () => node("c", "right", () => s.draw(new Graphics3D().plane({ width: 0.8, height: 1.6, position: [0.45, 0, 0], material }))));
    for (const light of lights) s.light(light);
    return s.shadows();
};
const LIGHTS: Record<string, LightData3D> = {
    ambient: { type: "ambient", intensity: 0.5 },
    sky: { type: "sky", intensity: 0.5 },
    sun: { type: "sun", orbit: 90, elevation: 20 },
    lamp: { type: "lamp", position: [0, 0, 2] },
    spot: { type: "spot", position: [0, 0, 3], angle: 60 },
    softBox: { type: "softBox", position: [0, 0, 3] },
};

describe.skipIf(!adapter)("a light for some objects only", () => {
    const at = (px: Uint8Array, x: number, y = 0): Rgb => { const i = (Math.floor((0.5 - y / 2) * SIZE) * SIZE + Math.floor((0.5 + x / 2) * SIZE)) * 4; return [px[i]!, px[i + 1]!, px[i + 2]!]; };
    const drawn = async (make: (one: ReturnType<typeof lab>) => Scene3D, issues = 0) => {
        const one = lab(), px = await one.draw(make(one)), said = one.issues();
        one.free();
        expect(said).toHaveLength(issues);
        return { px, said };
    };

    it.each(Object.keys(LIGHTS))("lights those as it lights everything, and nothing else: %s", { timeout: 60_000 }, async (type) => {
        for (const material of [WHITE, Mat.lit({ fill: "#ffffff", lighting: Lighting.toon() })]) {
            const light = LIGHTS[type]!;
            const all = (await drawn((one) => boards(one, [light], material))).px;
            const some = (await drawn((one) => boards(one, [{ ...light, only: ["group"] }], material))).px;
            expect(at(all, -0.45)[0]).toBeGreaterThan(40);
            expect(at(some, -0.45)).toEqual([0, 0, 0]);
            expect(at(some, 0.45)).toEqual(at(all, 0.45));
            expect(most((await drawn((one) => boards(one, [{ ...light, only: ["a", "c"] }], material))).px, all)).toBeLessThanOrEqual(1);
        }
    });

    it("has the shadows of the others in it", { timeout: 60_000 }, async () => {
        const scene = (one: ReturnType<typeof lab>, only?: string[]) => {
            const s = boards(one, [{ type: "sun", orbit: 90, elevation: 45, only }]);
            s.begin({ id: "d", name: "bar", transform: {} });
            s.draw(new Graphics3D().box({ width: 1.8, height: 0.2, depth: 0.2, position: [0, 0.6, 0.6], material: WHITE }));
            s.end();
            return s;
        };
        const { px } = await drawn((one) => scene(one, ["right"]));
        expect(at(px, 0.45, 0)[0]).toBeLessThan(20);
        expect(at(px, 0.45, -0.5)[0]).toBeGreaterThan(100);
        expect([at(px, 0.45, 0.6), at(px, -0.45, -0.5)]).toEqual([[0, 0, 0], [0, 0, 0]]);
    });

    it("is for the lines it names as for any other object, and takes their shadows", { timeout: 60_000 }, async () => {
        const sun: LightData3D = { type: "sun", orbit: 90, elevation: 20 };
        const ropes = (one: ReturnType<typeof lab>, stroke: LineStroke3D, light: LightData3D) => {
            const s = one.front(new Graphics3D()).light(light).shadows();
            [-0.5, 0.5].forEach((x, i) => {
                s.begin({ id: `n${i}`, name: ["left", "right"][i], transform: {} });
                s.draw(new Graphics3D().line({ points: [[x, -0.8, 0], [x, 0.8, 0]], stroke, material: WHITE }));
                s.end();
            });
            return s;
        };
        for (const stroke of [{ weight: 14 }, { weight: 0.3, weightUnit: "m" }] as LineStroke3D[]) {
            const all = (await drawn((one) => ropes(one, stroke, sun))).px, some = (await drawn((one) => ropes(one, stroke, { ...sun, only: ["right"] }))).px;
            const said = JSON.stringify(stroke);
            expect(at(all, -0.5)[0], said).toBeGreaterThan(40);
            expect([at(some, -0.5), at(some, 0.5)], said).toEqual([[0, 0, 0], at(all, 0.5)]);
        }
        // A bar that isn't in it is still in its way.
        const under = async (bar: boolean) => (await drawn((one) => {
            const s = boards(one, [{ type: "sun", orbit: 90, elevation: 45, only: ["right"] }]);
            s.begin({ id: "d", name: "bar", transform: {} });
            if (bar) s.draw(new Graphics3D().line({ points: [[-0.9, 0.6, 0.6], [0.9, 0.6, 0.6]], stroke: { weight: 0.2, weightUnit: "m" }, material: WHITE }));
            s.end();
            return s;
        })).px;
        expect(at(await under(false), 0.45, 0)[0]).toBeGreaterThan(100);
        expect(at(await under(true), 0.45, 0)[0]).toBeLessThan(20);
    });

    it("tells equal objects apart that are drawn as one", { timeout: 60_000 }, async () => {
        const crowd = (one: ReturnType<typeof lab>, only: string[]) => {
            const s = one.front(new Graphics3D()).light({ type: "sun", orbit: 90, elevation: 20, only });
            for (let i = 0; i < 100; i++) {
                s.begin({ id: `n${i}`, transform: { position: [((i % 10) - 4.5) * 0.2, (Math.floor(i / 10) - 4.5) * 0.2, 0] } });
                s.draw(new Graphics3D().plane({ width: 0.16, height: 0.16, material: WHITE }));
                s.end();
            }
            return s;
        };
        const lit = [...Array(100).keys()].filter((i) => i % 2 === 0 || i === 7);
        const { px } = await drawn((one) => crowd(one, lit.map((i) => `n${i}`)));
        const shown = [...Array(100).keys()].filter((i) => at(px, ((i % 10) - 4.5) * 0.2, (Math.floor(i / 10) - 4.5) * 0.2)[0] > 40);
        expect(shown).toEqual(lit);
    });

    it("is what a script asks about", { timeout: 60_000 }, async () => {
        const sun: LightData3D = { type: "sun", orbit: 90, elevation: 20, only: ["left"] };
        for (const material of [
            Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(light_at(in.world), 1.0); }"),
            Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(main_light(in).color, 1.0); }"),
            Mat.lit({ fill: "#ffffff", lighting: Lighting.shader("fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f { return s.color * l.color; }") }),
            Mat.lit({ fill: "#ffffff", lighting: Lighting.shader("fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { var sum = vec3f(0.0); for (var i = 0u; i < light_count(); i++) { sum += light_here(i).color; } return sum; }") }),
        ]) {
            const { px } = await drawn((one) => boards(one, [sun], material));
            expect(at(px, -0.45)[0]).toBeGreaterThan(200);
            expect(at(px, 0.45)).toEqual([0, 0, 0]);
        }
    });

    it("says which isn't there", { timeout: 60_000 }, async () => {
        const { said } = await drawn((one) => boards(one, [{ type: "sun", only: ["left", "hero"] }]), 1);
        expect(said[0]).toMatchObject({ kind: "missing", message: expect.stringContaining('"hero"') });
    });
});

import { readdirSync, readFileSync } from "node:fs";
import { Env, Graphics3D, Lighting, type LightingData3D } from "@motionscript/core";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, lab } from "./lab.js";

const FOLDER = new URL("../../../sdk/looks/", import.meta.url);
/** Each script with the uniforms its own first lines say to give it. */
const scripts = Object.fromEntries(readdirSync(FOLDER).filter((f) => f.endsWith(".wgsl")).map((file) => {
    const source = readFileSync(new URL(file, FOLDER), "utf8").replaceAll("\r\n", "\n"), given = /uniforms: (\{.*?\})/.exec(source)?.[1] ?? "{}";
    return [file.slice(0, -5), Lighting.shader(source, { uniforms: JSON.parse(given.replace(/(\w+):/g, '"$1":')) })];
}));

describe.skipIf(!adapter)("the lightings to copy from", () => {
    const one = adapter ? lab() : null!;
    afterAll(() => one?.free());
    const drawn = async (lighting: LightingData3D | null) => (await one.draw(one.front(new Graphics3D()
        .sphere({ radius: 0.8, segments: 64, material: { type: "lit", fill: "#c04828", roughness: 0.5 } })
        .plane({ width: 4, height: 4, position: [0, 0, -1], material: { type: "lit", fill: "#d8d4c8", roughness: 0.9 } }), Env.studio({ intensity: 0.3 }))
        .light({ type: "sun", orbit: 40, elevation: 40, intensity: 0.8 }).lighting(lighting))).slice();
    const apart = (a: Uint8Array, b: Uint8Array) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length;

    it("draw as they are, no two alike", async () => {
        const all: Uint8Array[] = [];
        for (const [name, script] of Object.entries(scripts)) {
            all.push(await drawn(script));
            expect(one.issues(), name).toEqual([]);
        }
        expect(all.length).toBeGreaterThanOrEqual(6);
        all.forEach((a, i) => all.slice(i + 1).forEach((b) => expect(apart(a, b)).toBeGreaterThan(1)));
    });

    it("say what the renderer's own three do", async () => {
        const kinds = { realistic: Lighting.realistic(), toon: Lighting.toon(), unlit: Lighting.unlit() };
        for (const [name, own] of Object.entries(kinds)) expect(apart(await drawn(own), await drawn(scripts[name]!)), name).toBeLessThan(6);
    });
});

import { describe, expect, it } from "vitest";
import { Graphics3D, Mat, type DataTexture3D, type MaterialOptions3D } from "@motionscript/core";
import { adapter, grey, lab, NORMALS, type Rgb } from "./lab.js";

/** One surface in every finish: the light it gives back, its pictures however they come, and what is left of them. */

const front: Rgb[] = [[0.01, 0.01, 1]];

/** A picture that has a value of `of` (0-255) at each texel, first row at the bottom. */
const picture = (size: number, of: (x: number, y: number) => readonly [number, number, number], more: Partial<DataTexture3D> = {}): DataTexture3D => ({
    width: size, height: size, wrapS: "repeat", wrapT: "repeat", ...more,
    data: Uint8Array.from(Array.from({ length: size * size }, (_, i) => [...of(i % size, Math.floor(i / size)), 255]).flat()),
});
/** Three patterns that have nothing to do with one another. */
const occlusion = (x: number, y: number) => 120 + ((x * 37 + y * 11) % 130);
const roughness = (x: number, y: number) => 60 + ((x * 13 + y * 53) % 190);
const metalness = (x: number, y: number) => ((x >> 2) + (y >> 3)) % 2 * 255;

const most = (a: Uint8Array, b: Uint8Array) => a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i]!)), 0);

describe.skipIf(!adapter)("a white surface in even light", () => {
    const finishes: Record<string, MaterialOptions3D> = {
        "a coat": { coat: {} },
        "a rough coat": { coat: { roughness: 0.5 } },
        "half a coat": { coat: { amount: 0.5, roughness: 0.2 } },
        "a tight sheen": { sheen: { roughness: 0.3 } },
        "a soft sheen": { sheen: {} },
        "scratches": { brushed: {} },
        "a sheen under a coat": { sheen: {}, coat: { roughness: 0.1 } },
    };
    for (const [name, finish] of Object.entries(finishes)) {
        it(`gives back what it gets with ${name}`, { timeout: 60_000 }, async () => {
            const one = lab();
            for (const metalness of [0, 1]) {
                for (const roughness of [0, 0.3, 0.6, 1]) {
                    const seen = (await one.lit(grey(0.5), Mat.lit({ fill: "#ffffff", metalness, roughness, ...finish }), NORMALS)).flat();
                    const at = `metalness ${metalness}, roughness ${roughness}`;
                    expect(Math.max(...seen), at).toBeLessThan(0.52);
                    expect(Math.min(...seen), at).toBeGreaterThan(0.45);
                }
            }
            one.free();
        });
    }

    it("gives back no more through a film, whatever its colour", { timeout: 60_000 }, async () => {
        const one = lab();
        for (const thickness of [150, 300, 450, 700]) {
            const seen = (await one.lit(grey(0.5), Mat.lit({ fill: "#ffffff", metalness: 1, roughness: 0.2, film: { thickness } }), NORMALS)).flat();
            expect(Math.max(...seen), `${thickness} nm`).toBeLessThan(0.53);
        }
        one.free();
    });
});

describe.skipIf(!adapter)("pictures", () => {
    const draw = (one: ReturnType<typeof lab>, maps: MaterialOptions3D["maps"]) =>
        one.draw(one.front(new Graphics3D().sphere({ radius: 1, segments: 96, material: Mat.lit({ fill: "#d0a060", maps: { repeat: 3, ...maps } }) }), grey(0.4)).light({ type: "point", intensity: 90 }, { position: [3, 4, 6] }));

    it("are the same packed in one and given apart", { timeout: 60_000 }, async () => {
        const one = lab();
        const packed = await draw(one, { orm: picture(32, (x, y) => [occlusion(x, y), roughness(x, y), metalness(x, y)]) });
        const single = (of: (x: number, y: number) => number) => picture(32, (x, y) => [of(x, y), of(x, y), of(x, y)]);
        const apart = await draw(one, { occlusion: single(occlusion), roughness: single(roughness), metalness: single(metalness) });
        expect(most(packed, apart)).toBeLessThanOrEqual(1);
        // They do something: without them it is another picture.
        expect(most(packed, await draw(one, {}))).toBeGreaterThan(40);
        one.free();
    });

    it("may differ in size, in which way they run, and may be missing", { timeout: 60_000 }, async () => {
        const one = lab();
        const coarse = picture(8, (x, y) => [0, roughness(x, y), 0], { magFilter: "nearest", minFilter: "nearest" });
        const fine = picture(32, (x, y) => [0, roughness(x >> 2, y >> 2), 0], { magFilter: "nearest", minFilter: "nearest" });
        const metal = picture(32, (x, y) => [0, 0, metalness(x, y)], { magFilter: "nearest", minFilter: "nearest" });
        const flipped = picture(32, (x, y) => [0, 0, metalness(x, 31 - y)], { flipY: true, magFilter: "nearest", minFilter: "nearest" });
        // Packed at the size of the finer one, so a coarse picture is stretched and its edges are soft.
        const [even, mixed] = [await draw(one, { roughness: fine, metalness: metal }), await draw(one, { roughness: coarse, metalness: metal })];
        expect(even.reduce((sum, v, i) => sum + Math.abs(v - mixed[i]!), 0) / even.length).toBeLessThan(3);
        expect(most(even, await draw(one, { roughness: fine, metalness: flipped }))).toBeLessThanOrEqual(1);
        // Roughness alone leaves metalness at the mesh's own, which is none.
        expect(most(await draw(one, { roughness: fine }), await draw(one, { roughness: fine, metalness: picture(4, () => [0, 0, 0]) }))).toBeLessThanOrEqual(1);
        one.free();
    });

    it("say which way is up by their green, however their rows run", { timeout: 60_000 }, async () => {
        const one = lab();
        // Everything leans up, so it takes light from above that a flat board, edge on to it, would not.
        const lean = (green: number, flipY?: boolean) => picture(8, () => [128, green, 218], { flipY });
        const seen = async (normal: DataTexture3D, rotation = 0) => {
            const g = new Graphics3D().plane({ width: 2, height: 2, material: Mat.lit({ fill: "#ffffff", maps: { normal, rotation } }) });
            return (await one.draw(one.front(g).light({ type: "directional", intensity: 2 }, { position: [0, 10, 0] })))[(48 * 96 + 48) * 4]!;
        };
        expect(await seen(lean(218))).toBeGreaterThan(80);
        expect(await seen(lean(38))).toBeLessThan(10);
        // Turned upside down, either way, down is up.
        expect(await seen(lean(38, true))).toBeGreaterThan(80);
        expect(await seen(lean(38), 180)).toBeGreaterThan(80);
        one.free();
    });

    it("make a bumpy surface duller where its bumps are too small to see", { timeout: 60_000 }, async () => {
        const one = lab();
        // Waves that alternate every texel: from afar they average to a flat normal.
        const waves = picture(64, (x) => [x % 2 ? 205 : 51, 128, 233]);
        const shine = async (maps: MaterialOptions3D["maps"]) => {
            const g = new Graphics3D().sphere({ radius: 1, segments: 128, material: Mat.lit({ fill: "#000000", roughness: 0.15, maps }) });
            const px = await one.draw(one.front(g).light({ type: "point", intensity: 40 }, { position: [0, 0, 8] }));
            return Math.max(...Array.from({ length: 400 }, (_, i) => px[((38 + Math.floor(i / 20)) * 96 + 38 + (i % 20)) * 4]!));
        };
        expect(await shine({})).toBeGreaterThan(240);
        expect(await shine({ normal: waves, repeat: 40 })).toBeLessThan(120);
        one.free();
    });

    it("are let go of when a material has others", { timeout: 60_000 }, async () => {
        const one = lab();
        const single = (n: number) => picture(16, (x, y) => [(x * n + y) % 256, (x + y * n) % 256, 0]);
        const same = { roughness: single(3), metalness: single(5) };
        await draw(one, same);
        const held = one.stats().pictures3d!;
        for (let i = 0; i < 40; i++) await draw(one, { roughness: single(i + 7), occlusion: single(i + 50), normal: single(i + 90) });
        expect(one.stats().pictures3d).toBeGreaterThan(held + 40);
        for (let i = 0; i < 260; i++) await draw(one, same);
        expect(one.stats().pictures3d).toBe(held);
        one.free();
    });

    it("cost a plain surface no shader of its own", { timeout: 60_000 }, async () => {
        const one = lab();
        await one.lit(grey(0.5), Mat.lit({ fill: "#ffffff" }), front);
        const plain = one.stats().pipelines3d!;
        await one.lit(grey(0.5), Mat.lit({ fill: "#ff0000", roughness: 0.2, metalness: 1, emission: "#101010" }), front);
        expect(one.stats().pipelines3d).toBe(plain);
        await one.lit(grey(0.5), Mat.lit({ fill: "#ff0000", coat: {} }), front);
        expect(one.stats().pipelines3d).toBe(plain + 1);
        one.free();
    });
});

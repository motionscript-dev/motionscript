import { describe, expect, it } from "vitest";
import { Env, Graphics2D, Graphics3D, Mat, Scene3D, Solid, Tex, type DataTexture3D, type LitMaterial3D, type MaterialOptions3D } from "@motionscript/core";
import { adapter, grey, lab, most, NORMALS, picture, sunAt, type Rgb } from "./lab.js";

/** One surface in every finish: the light it gives back, its pictures however they come, and what is left of them. */

const front: Rgb[] = [[0.01, 0.01, 1]];

/** Three patterns that have nothing to do with one another. */
const occlusion = (x: number, y: number) => 120 + ((x * 37 + y * 11) % 130);
const roughness = (x: number, y: number) => 60 + ((x * 13 + y * 53) % 190);
const metalness = (x: number, y: number) => ((x >> 2) + (y >> 3)) % 2 * 255;

describe.skipIf(!adapter)("a white surface in even light", () => {
    const finishes: Record<string, MaterialOptions3D> = {
        "a coat": { coat: {} },
        "a rough coat": { coat: { roughness: 0.5 } },
        "half a coat": { coat: { amount: 0.5, roughness: 0.2 } },
        "a tight sheen": { sheen: { roughness: 0.3 } },
        "a soft sheen": { sheen: {} },
        "scratches": { brushed: {} },
        "clear glass": { glass: {} },
        "glass under a sheen": { glass: {}, sheen: {} },
        "glass under a coat and a tight sheen": { glass: { thickness: 0.4 }, coat: {}, sheen: { roughness: 0.3 } },
        "a sheen under a coat": { sheen: {}, coat: { roughness: 0.1 } },
    };
    for (const [name, finish] of Object.entries(finishes)) {
        it(`gives back what it gets with ${name}`, { timeout: 60_000 }, async () => {
            const one = lab();
            // Glass shows what is behind it, so there is as much of that.
            const around = { ...grey(0.5), background: true };
            for (const metalness of [0, 1]) {
                for (const roughness of [0, 0.3, 0.6, 1]) {
                    const seen = (await one.lit(around, Mat.lit({ fill: "#ffffff", metalness, roughness, ...finish }), NORMALS)).flat();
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

describe.skipIf(!adapter)("glass", () => {
    it("has its tint whatever its thickness, pure colours too", { timeout: 60_000 }, async () => {
        const one = lab();
        const seen = async (glass: object) => (await one.draw(one.front(new Graphics3D().sphere({ radius: 1, segments: 64, material: Mat.lit({ fill: "#ffffff", roughness: 0, glass }) }), { ...grey(0.5), background: true })));
        const none = await seen({ tint: "#ff0000", thickness: 0 });
        for (const thickness of [0, 0.001, 0.5]) {
            const pure = await seen({ tint: "#ff0000", thickness });
            expect(most(pure, await seen({ tint: "#ff0101", thickness })), `${thickness}`).toBeLessThanOrEqual(3);
            if (thickness < 0.01) expect(most(pure, none), `${thickness}`).toBeLessThanOrEqual(3);
        }
        // Red goes through, and what it reflects keeps its green.
        const at = (48 * 96 + 48) * 4;
        expect(none[at]).toBeGreaterThan(150);
        expect(none[at + 1]).toBeGreaterThan(5);
        expect(none[at + 1]).toBeLessThan(90);
        one.free();
    });

    it("bends light alike however far off an orthographic camera is", { timeout: 60_000 }, async () => {
        const one = lab();
        const stripes = Mat.lit({ lighting: { type: "unlit" }, maps: { color: picture(64, (x) => (x % 16 < 8 ? [255, 255, 255] : [0, 0, 0])) } });
        const scene = new Graphics3D().mesh(Solid.plane({ width: 2, height: 2 }), { material: stripes, position: [0, 0, -1] }).mesh(Solid.plane({ width: 2, height: 2 }), { material: Mat.lit({ roughness: 0, glass: { thickness: 0.8 } }) });
        const near = await one.draw(one.front(scene, undefined, 3));
        expect(most(near, await one.draw(one.front(scene, undefined, 30)))).toBeLessThanOrEqual(2);
        one.free();
    });
});

describe.skipIf(!adapter)("a brushed surface", () => {
    /** The largest step between two pixels that lie on the shape. */
    const step = (px: Uint8Array, inside: Uint8Array) => {
        let worst = 0;
        const on = (i: number) => inside[i * 4] === 255;
        for (let y = 1; y < 95; y++) for (let x = 1; x < 95; x++) {
            const i = y * 96 + x;
            if ([i, i + 1, i - 1, i + 96, i - 96].every(on)) worst = Math.max(worst, Math.abs(px[i * 4]! - px[i * 4 + 4]!), Math.abs(px[i * 4]! - px[i * 4 + 384]!));
        }
        return worst;
    };
    const vase = Solid.lathe({ points: Array.from({ length: 25 }, (_, i): [number, number] => [0.55 + 0.2 * Math.sin(i / 5), i / 13 - 0.92]), segments: 96 });
    for (const [name, solid, rotation] of [["torus", Solid.torus({ radius: 0.65, thickness: 0.28, segments: [48, 128] }), [50, 0, 0]], ["vase", vase, [20, 0, 0]], ["ball", Solid.sphere({ radius: 0.9, segments: 96 }), [0, 0, 0]]] as const) {
        it(`has no borders between its streaks on a ${name}`, { timeout: 60_000 }, async () => {
            const one = lab();
            const draw = (material: Partial<LitMaterial3D>) => one.draw(one.front(new Graphics3D().mesh(solid, { material: Mat.lit({ metalness: 1, roughness: 0.45, ...material }), rotation: { x: rotation[0], y: rotation[1], z: rotation[2] } }), Env.studio()));
            const inside = await draw({ lighting: { type: "unlit" }, fill: "#ffffff" }), plain = await draw({}), streaked = await draw({ brushed: { amount: 0.9 } });
            expect(most(streaked, plain)).toBeGreaterThan(20);
            expect(step(streaked, inside)).toBeLessThan(step(plain, inside) + 24);
            one.free();
        });
    }
});

describe.skipIf(!adapter)("pictures", () => {
    const draw = (one: ReturnType<typeof lab>, maps: MaterialOptions3D["maps"]) =>
        one.draw(one.front(new Graphics3D().sphere({ radius: 1, segments: 96, material: Mat.lit({ fill: "#d0a060", maps: { repeat: 3, ...maps } }) }), grey(0.4)).light({ type: "lamp", intensity: 28, position: [3, 4, 6] }));

    it("are tinted by a noise in the fill", { timeout: 60_000 }, async () => {
        const one = lab(), noise = { noise: "fbm", scale: 3, colors: ["#404040", "#ffffff"] } as const;
        const seen = (material: Partial<LitMaterial3D>) => one.draw(one.front(new Graphics3D().sphere({ radius: 1, segments: 96, material: Mat.lit({ lighting: { type: "unlit" }, ...material }) })));
        const red = picture(8, () => [255, 0, 0]);
        const tinted = await seen({ fill: noise, maps: { color: red } }), alone = await seen({ fill: noise });
        expect(most(alone, await seen({ fill: "#ffffff" }))).toBeGreaterThan(60);
        for (let i = 0; i < tinted.length; i += 4) {
            expect(Math.abs(tinted[i]! - alone[i]!)).toBeLessThanOrEqual(1);
            expect(tinted[i + 1]).toBe(0);
        }
        expect(one.issues()).toEqual([]);
        one.free();
    });

    it("bump a thing alike however large the group it is in", { timeout: 60_000 }, async () => {
        const one = lab();
        for (const more of [{}, { subsurface: { radius: 0.05 } }]) {
            const seen = (by: number, normal: number) => one.draw(new Scene3D().orthographic({ position: [0, 0, 10], target: [0, 0, 0], frustumHeight: 2 * by }).tone({ mapping: "none" }).light({ type: "sun", ...sunAt([1, 1, 1]) })
                .draw(new Graphics3D().mesh(Solid.sphere({ radius: 0.9, segments: 96 }), { material: Mat.lit({ fill: "#cccccc", maps: { normal: { noise: "fbm", scale: 6 } }, relief: { normal }, ...("subsurface" in more && { subsurface: { radius: 0.05 * by } }) }), scale: by })));
            const own = await seen(1, 1);
            expect(most(own, await seen(1, 0))).toBeGreaterThan(40);
            for (const by of [0.25, 3]) {
                const seenBy = await seen(by, 1);
                // But for a pixel or two at its rim.
                expect(own.filter((v, i) => Math.abs(v - seenBy[i]!) > 1).length, `${by}`).toBeLessThan(10);
            }
        }
        one.free();
    });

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
        expect(most(await draw(one, { roughness: fine }), await draw(one, { roughness: fine, metalness: picture(4, () => [0, 0, 0], { magFilter: "nearest", minFilter: "nearest" }) }))).toBeLessThanOrEqual(1);
        one.free();
    });

    it("say which way is up by their green, however their rows run", { timeout: 60_000 }, async () => {
        const one = lab();
        // Everything leans up, so it takes light from above that a flat board, edge on to it, would not.
        const lean = (green: number, flipY?: boolean) => picture(8, () => [128, green, 218], { flipY });
        const seen = async (normal: DataTexture3D, rotation = 0) => {
            const g = new Graphics3D().plane({ width: 2, height: 2, material: Mat.lit({ fill: "#ffffff", maps: { normal, rotation } }) });
            return (await one.draw(one.front(g).light({ type: "sun", intensity: 0.64, elevation: 90 })))[(48 * 96 + 48) * 4]!;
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
            const px = await one.draw(one.front(g).light({ type: "lamp", intensity: 12.7, position: [0, 0, 8] }));
            return Math.max(...Array.from({ length: 400 }, (_, i) => px[((38 + Math.floor(i / 20)) * 96 + 38 + (i % 20)) * 4]!));
        };
        expect(await shine({})).toBeGreaterThan(240);
        expect(await shine({ normal: waves, repeat: 40 })).toBeLessThan(120);
        one.free();
    });

    it("repeat beside one that doesn't", { timeout: 60_000 }, async () => {
        const one = lab();
        const half = picture(64, (x) => [0, 0, x < 32 ? 0 : 255]);
        const edges = async (maps: MaterialOptions3D["maps"]) => {
            const px = await one.draw(one.front(new Graphics3D().plane({ width: 2, height: 2, material: Mat.lit({ fill: "#ffffff", maps: { repeat: 4, ...maps } }) })).light({ type: "ambient", intensity: 0.64 }));
            let count = 0;
            for (let x = 1; x < 96; x++) if (Math.abs(px[(80 * 96 + x) * 4]! - px[(80 * 96 + x - 1) * 4]!) > 60) count++;
            return count;
        };
        const alone = await edges({ metalness: half });
        expect(alone).toBeGreaterThanOrEqual(7);
        expect(await edges({ metalness: half, roughness: picture(4, () => [0, 200, 0], { wrapS: "clamp", wrapT: "clamp" }) })).toBe(alone);
        one.free();
    });

    it("hold a bounded number of bytes while one of them moves", { timeout: 120_000 }, async () => {
        const one = lab();
        const still = picture(1024, (x) => [0, 0, x & 255]);
        const held: number[] = [];
        for (let i = 0; i < 60; i++) {
            const drawn = Tex.surface(new Graphics2D().rect({ width: 1024, height: 1024 }).fill(`rgb(0,${i},0)`), { width: 1024, height: 1024 });
            await one.draw(one.front(new Graphics3D().box({ material: Mat.lit({ metalness: 1, roughness: 1, maps: { roughness: drawn, metalness: still } }) })));
            held.push(one.stats().packed3dMiB!);
        }
        // A 1024 x 1024 pack with its mips is 5.3 MiB: the one that is drawn, and up to 64 MiB that may be again.
        expect(held[0]).toBeGreaterThan(5);
        expect(Math.max(...held)).toBeLessThan(75);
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

    it("gets no indirect light's shader that nothing asked for", { timeout: 60_000 }, async () => {
        const one = lab();
        const drawn = async (bounce: number) => {
            await one.draw(one.front(new Graphics3D().sphere({ radius: 0.5, material: Mat.lit({ fill: "#ffffff" }) })).indirect({ bounce, reach: 0.5 }));
            return one.stats().pipelines3d!;
        };
        const alone = await drawn(0);
        // Gathering and evening out with a bounce, and the wide view with its light; the last evening out is the same.
        expect(await drawn(1)).toBe(alone + 3);
        expect(await drawn(0)).toBe(alone + 3);
        one.free();
    });
});

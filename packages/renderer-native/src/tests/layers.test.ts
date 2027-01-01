import { describe, expect, it } from "vitest";
import { Graphics3D, Mask, Scene3D, Solid, type DataTexture3D, type LayerMaterial3D, type LitMaterial3D, type MaterialLayer3D } from "@motionscript/core";
import { adapter, lab, most, picture } from "./lab.js";

/** What lies over a material: with a colour all that it is, without one only what it states. */

const wave = (x: number, k: number) => Math.round(128 + 100 * Math.sin((x / 64) * Math.PI * 2 * k));
const PICTURES = {
    color: picture(64, (x, y) => [wave(x, 1), wave(y, 1), 90]),
    normal: picture(64, (x, y) => {
        const [u, v] = [wave(x, 2) / 127.5 - 1, wave(y, 1) / 127.5 - 1].map((k) => k * 0.6) as [number, number];
        return [u, v, Math.sqrt(1 - u * u - v * v)].map((k) => Math.round((k + 1) * 127.5)) as [number, number, number];
    }),
    orm: picture(64, (x, y) => [255, wave(x + y, 1), wave(y, 2)]),
};
const BASE: LitMaterial3D = {
    fill: "#2040c0", roughness: 0.3, metalness: 1, ior: 2, emission: "#200000", coat: { amount: 1, roughness: 0.2 }, sheen: { amount: 0.6, color: "#40ff40", roughness: 0.4 },
    brushed: { amount: 0.8, angle: 30 }, film: { amount: 1, thickness: 500 }, maps: { normal: { noise: "fbm", scale: 6 } },
};
const OVER: Record<string, LayerMaterial3D> = {
    "a colour": { fill: "#c04020", roughness: 0.6 },
    metal: { fill: "#c0a040", metalness: 1, roughness: 0.3 },
    coat: { fill: "#c04020", coat: { amount: 0.7, roughness: 0.3 }, ior: 1.7 },
    sheen: { fill: "#c04020", roughness: 0.9, sheen: { amount: 0.8, color: "#ffffff", roughness: 0.5 } },
    brushed: { fill: "#c0c0c0", metalness: 1, roughness: 0.4, brushed: { amount: 0.7, angle: 60 } },
    film: { fill: "#202020", roughness: 0.2, film: { amount: 1, thickness: 420, ior: 1.4 } },
    emission: { fill: "#202020", emission: "#ff8000", emissionStrength: 0.6 },
    "a scan": { maps: { ...PICTURES } },
    "a scan in metres": { maps: { ...PICTURES, size: 0.7, rotation: 20, offset: [0.1, 0.3] }, relief: { normal: 1.5 } },
    "a scan from three sides": { maps: { ...PICTURES, size: 0.7, projection: "object" } },
    "a scan of the world": { maps: { ...PICTURES, size: 0.6, projection: "world" } },
    "a tinted scan": { fill: "#80ff80", maps: { ...PICTURES, repeat: 2 } },
    "a gradient over a scan's bumps": { fill: [{ type: "linear-gradient", colors: ["#ff0000", "#0000ff"] }] as never, maps: { normal: PICTURES.normal, size: 0.7 } },
    noises: { fill: "#c0a080", maps: { normal: { noise: "cells", scale: 3, octaves: 1 }, roughness: { noise: "fbm", scale: 4 } } },
};
const SHAPES = {
    box: (material: LitMaterial3D) => new Graphics3D().mesh(Solid.box({ width: 1, height: 1, depth: 1 }), { material, rotation: [20, 30, 0] }),
    sphere: (material: LitMaterial3D) => new Graphics3D().sphere({ radius: 0.7, segments: 64, material }),
};
const seen = (g: Graphics3D) => new Scene3D().perspective({ position: [0, 0.4, 3], target: [0, 0, 0], fov: 35 }).tone({ mapping: null })
    .light({ type: "ambient", intensity: 0.3 }).light({ type: "sun", intensity: 0.7, orbit: 27, elevation: 34 }).draw(g);
/** How far two pictures are apart on the thing itself, 0-255: a highlight's own pixels may differ by more. */
const apart = (a: Uint8Array, b: Uint8Array) => {
    const off = Array.from(a, (v, i) => Math.abs(v - b[i]!)).filter((_, i) => i % 4 < 3 && a[i - (i % 4) + 3]! + b[i - (i % 4) + 3]! > 0 && a[i]! + b[i]! > 0).sort((x, y) => x - y);
    return off.length ? off[Math.floor(off.length * 0.99)]! : 0;
};
const under = (layers: readonly MaterialLayer3D[], base: LitMaterial3D = BASE): LitMaterial3D => ({ ...base, layers });

describe.runIf(adapter)("layers of whole materials", () => {
    it("are where they are whole the same as a mesh of that alone", { timeout: 120_000 }, async () => {
        const one = lab(192), off: string[] = [];
        for (const [shape, body] of Object.entries(SHAPES)) {
            for (const [name, material] of Object.entries(OVER)) {
                const alone = await one.draw(seen(body(material))), over = await one.draw(seen(body(under([{ material }]))));
                const by = apart(alone, over);
                if (by > 4) off.push(`${name} on a ${shape}: ${by}`);
            }
        }
        one.free();
        expect(off).toEqual([]);
    });

    it("leave what is under them where there is none of them", { timeout: 60_000 }, async () => {
        const one = lab(192);
        const base = await one.draw(seen(SHAPES.box(BASE)));
        for (const [name, material] of Object.entries(OVER)) expect(most(base, await one.draw(seen(SHAPES.box(under([{ strength: 0, material }]))))), name).toBeLessThanOrEqual(1);
        one.free();
    });

    it("change only what they state without a colour", { timeout: 60_000 }, async () => {
        const one = lab(192), plain: LitMaterial3D = { fill: "#c04020", roughness: 0.8 };
        const marks: LayerMaterial3D[] = [{ coat: { amount: 1, roughness: 0.1 } }, { roughness: 0.2 }, { sheen: { amount: 1, color: "#8080ff", roughness: 0.5 } }, { film: { amount: 1, thickness: 400 } }, { emission: "#004000" }, { ior: 2 }, { maps: { normal: PICTURES.normal } }];
        for (const material of marks) {
            const own = await one.draw(seen(SHAPES.sphere({ ...plain, ...material })));
            expect(apart(own, await one.draw(seen(SHAPES.sphere(under([{ material }], plain))))), JSON.stringify(Object.keys(material))).toBeLessThanOrEqual(3);
            expect(most(own, await one.draw(seen(SHAPES.sphere(plain)))), JSON.stringify(Object.keys(material))).toBeGreaterThan(8);
        }
        one.free();
    });

    it("let light into and through themselves", { timeout: 120_000 }, async () => {
        const one = lab(192), paint: LitMaterial3D = { fill: "#c04020", roughness: 0.6 };
        const behind = (material: LitMaterial3D) => seen(SHAPES.sphere(material).plane({ width: 1, height: 3, position: [0.5, 0, -1.5], material: { lighting: { type: "unlit" }, fill: "#00ff00" } }));
        for (const material of [{ fill: "#ffffff", roughness: 0.1, glass: { amount: 1, thickness: 0.2, tint: "#80c0ff" } }, { fill: "#e0c0a0", roughness: 0.5, subsurface: { amount: 1, color: "#ff8060", radius: 0.1 } }] as LayerMaterial3D[]) {
            const alone = await one.draw(behind(material));
            expect(apart(alone, await one.draw(behind(under([{ material }], paint)))), Object.keys(material).at(-1)).toBeLessThanOrEqual(4);
            const covered = await one.draw(behind({ ...material, layers: [{ material: { fill: "#c04020", roughness: 0.6 } }] }));
            expect(apart(covered, await one.draw(behind(paint))), Object.keys(material).at(-1)).toBeLessThanOrEqual(4);
        }
        one.free();
    });

    it("lie on nothing where what is under them has no strength", { timeout: 60_000 }, async () => {
        const one = lab(192), paint: LayerMaterial3D = { fill: "#c04020", roughness: 0.6 };
        const nothing = await one.draw(seen(new Graphics3D()));
        expect(most(nothing, await one.draw(seen(SHAPES.box({ ...BASE, strength: 0 }))))).toBe(0);
        const thin = under([{ strength: 0, material: paint }], { ...BASE, strength: 0 });
        expect(most(nothing, await one.draw(seen(SHAPES.box(thin))))).toBeLessThanOrEqual(1);
        const full = under([{ material: paint }], { ...BASE, strength: 0 });
        expect(apart(await one.draw(seen(SHAPES.box(paint))), await one.draw(seen(SHAPES.box(full))))).toBeLessThanOrEqual(3);
        one.free();
    });

    it("may be as many as there are pictures to say where", { timeout: 60_000 }, async () => {
        const one = lab(192), N = 49, base: LitMaterial3D = { fill: "#000000", roughness: 1 };
        const layers = Array.from({ length: N }, (_, i): MaterialLayer3D => ({
            mask: Mask.picture(picture(7, (x, y) => (y * 7 + x === i ? [255, 255, 255] : [0, 0, 0])), { scale: 1 }),
            material: { fill: `rgb(${40 + 4 * i}, ${240 - 4 * i}, 90)`, roughness: 1 },
        }));
        const board = (material: LitMaterial3D) => one.front(new Graphics3D().plane({ width: 2, height: 2, material })).light({ type: "ambient", intensity: 1 });
        const px = await one.draw(board({ ...base, layers }));
        const missing = layers.filter((layer, i) => {
            const x = Math.floor(((i % 7) + 0.5) * (192 / 7)), y = Math.floor((6 - Math.floor(i / 7) + 0.5) * (192 / 7)), at = (y * 192 + x) * 4;
            return Math.abs(px[at]! - (40 + 4 * i)) > 12 || Math.abs(px[at + 1]! - (240 - 4 * i)) > 12;
        });
        expect(missing.length).toBe(0);
        expect(one.issues()).toEqual([]);
        one.free();
    });

    it("may all be scans", { timeout: 60_000 }, async () => {
        const one = lab(192);
        const scans = Array.from({ length: 24 }, (_, i): MaterialLayer3D => ({ strength: i === 0 ? 1 : 0.5, material: { maps: { color: picture(16, () => [10 * i, 200, 40]), normal: PICTURES.normal, orm: PICTURES.orm, size: 0.3 + i / 10 } } }));
        expect(apart(await one.draw(seen(SHAPES.box(scans[0]!.material))), await one.draw(seen(SHAPES.box(under(scans)))))).toBeLessThanOrEqual(3);
        one.free();
    });

    /** Bars two texels wide, `turn` texels along. */
    const bars = (width: number, turn = 0, revision = 0): DataTexture3D => ({ width, height: 4, wrapS: "repeat", wrapT: "repeat", revision, data: Uint8Array.from({ length: width * 16 }, (_, i) => (i % 4 === 3 || ((i >> 2) + turn) % 4 < 2 ? 255 : 0)) });
    const board = (material: LitMaterial3D) => new Scene3D().orthographic({ position: [0, 0, 5], target: [0, 0, 0], frustumHeight: 1 }).tone({ mapping: null }).light({ type: "ambient", intensity: 1 })
        .draw(new Graphics3D().plane({ width: 1, height: 1, material }));
    /** `share` of the picture's width across the board. */
    const close = (color: DataTexture3D, share: number): LayerMaterial3D => ({ maps: { color, repeat: [share, 1] }, roughness: 1 });

    it("show their pictures as finely as a mesh does, however many there are", { timeout: 60_000 }, async () => {
        const one = lab(192), before = one.stats().packed3dMiB!;
        for (const [width, layers] of [[8192, 1], [4096, 1], [2048, 8]] as const) {
            const top = close(bars(width), 64 / width), alone = await one.draw(board(top));
            // The others are too small to be told apart from a colour, and lie under it.
            const under = Array.from({ length: layers - 1 }, (_, i): MaterialLayer3D => ({ material: { maps: { color: picture(4, () => [i * 20, 0, 0]) } } }));
            const over = await one.draw(board({ fill: "#0000ff", layers: [{ material: top }, ...under] }));
            expect(apart(alone, over), `${layers} of ${width}`).toBeLessThanOrEqual(3);
            expect(most(alone, new Uint8Array(alone.length)), `${layers} of ${width}`).toBeGreaterThan(200);
        }
        expect(one.stats().packed3dMiB! - before).toBeGreaterThan(8 * 2048 * 4 * 4 / 2 ** 20);
        one.free();
    });

    it("take no more than there is room for, all 64 of them", { timeout: 60_000 }, async () => {
        const one = lab(192), before = one.stats().packed3dMiB!, large = picture(2048, (x, y) => [x >> 3, y >> 3, 90]);
        const layers = Array.from({ length: 64 }, (_, i): MaterialLayer3D => ({ strength: 0.5, material: { maps: { color: i ? picture(4, () => [i * 4, 90, 0]) : large } } }));
        await one.draw(board({ fill: "#0000ff", layers }));
        // At 2048 they would be 1365.
        expect(one.stats().packed3dMiB! - before).toBeGreaterThan(300);
        expect(one.stats().packed3dMiB! - before).toBeLessThanOrEqual(512);
        expect(one.issues()).toEqual([expect.objectContaining({ message: expect.stringMatching(/colours are held to 1024x1024 pixels, where the largest is 2048x2048/) })]);
        one.free();
    });

    it("share that room between their colours and the rest, and say what is smaller", { timeout: 60_000 }, async () => {
        const one = lab(192), before = one.stats().packed3dMiB!, [color, normal] = [90, 255].map((b) => picture(2048, () => [128, 128, b])) as [DataTexture3D, DataTexture3D];
        const layers = (rest: boolean) => Array.from({ length: 14 }, (_, i): MaterialLayer3D => ({ strength: 0.5, material: { maps: { color: i ? picture(4, () => [i * 4, 90, 0]) : color, ...(rest && { normal: i ? picture(4, () => [128, 128, 255 - i]) : normal }) } } }));
        const [alone, more] = [layers(false), layers(true)];
        await one.draw(board({ fill: "#0000ff", layers: alone }));
        expect(one.stats().packed3dMiB! - before).toBeGreaterThan(290);
        expect(one.issues()).toEqual([]);
        const fresh = lab(192), start = fresh.stats().packed3dMiB!, drawn = await one.draw(board({ fill: "#0000ff", layers: more }));
        expect(one.issues()).toEqual([expect.objectContaining({ message: expect.stringMatching(/most: the bumps, roughness and metalness are held to 1024x1024/) })]);
        // Whatever was drawn before it.
        expect(most(drawn, await fresh.draw(board({ fill: "#0000ff", layers: more })))).toBe(0);
        expect(fresh.stats().packed3dMiB! - start).toBeGreaterThan(370);
        expect(fresh.stats().packed3dMiB! - start).toBeLessThan(380);
        [one, fresh].forEach((l) => l.free());
    });

    it("follow a picture that changes, in what it holds and in its size", { timeout: 60_000 }, async () => {
        const one = lab(192), still = picture(16, () => [200, 40, 40]), moving = bars(64);
        const many = Array.from({ length: 40 }, (_, i): MaterialLayer3D => ({ strength: 0, material: { maps: { color: picture(4, () => [i, 0, 0]) } } }));
        const both = () => board({ fill: "#0000ff", layers: [...many, { strength: 0.5, material: close(moving, 1) }, { material: close(still, 1) }] });
        const first = (await one.draw(both())).slice();
        for (const next of [bars(64, 1, 1), bars(128, 0, 2), bars(32, 0, 3)]) {
            Object.assign(moving, next);
            const fresh = lab(192), drawn = await one.draw(both());
            expect(most(drawn, first)).toBeGreaterThan(40);
            expect(most(drawn, await fresh.draw(both()))).toBe(0);
            fresh.free();
        }
        one.free();
    });
});

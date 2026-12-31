import { describe, expect, it } from "vitest";
import { Graphics3D, Mask, Scene3D, Solid, type LayerMaterial3D, type LitMaterial3D, type MaterialLayer3D } from "@motionscript/core";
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
});

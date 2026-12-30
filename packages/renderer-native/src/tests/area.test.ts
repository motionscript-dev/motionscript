import { readFileSync } from "node:fs";
import { Graphics3D, Mat, Scene3D, type LampLight3D, type LitMaterial3D, type SoftBoxLight3D } from "@motionscript/core";
import { describe, expect, it } from "vitest";
import { adapter, lab, linear, type Rgb } from "./lab.js";

/** Soft boxes, held against as many small lamps as a panel takes. */

const N = 32;
const dot = (a: Rgb, b: Rgb) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Rgb, b: Rgb): Rgb => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Rgb): Rgb => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };
const rad = (degrees: number) => (degrees * Math.PI) / 180;

/** The renderer's table of a highlight's whole light, as its shaders read it. */
const LUT = (() => {
    const text = readFileSync(new URL("../../../renderer/crates/render3d/src/dfg.rs", import.meta.url), "utf8");
    const half = (h: number) => (h & 0x7c00 ? (1 + (h & 0x3ff) / 1024) * 2 ** (((h >> 10) & 31) - 15) : ((h & 0x3ff) / 1024) * 2 ** -14);
    return (text.split("[u16; 512]")[1]!.split(";")[0]!.match(/0x[0-9a-f]+/g) ?? []).map((v) => half(Number(v)));
})();
function dfg(roughness: number, cos: number): [number, number] {
    const at = (v: number) => Math.min(Math.max(v * 16 - 0.5, 0), 15);
    const [x, y] = [at(roughness), at(cos)], [i, j] = [Math.min(Math.floor(x), 14), Math.min(Math.floor(y), 14)], [s, t] = [x - i, y - j];
    const of = (k: number) => {
        const v = (a: number, b: number) => LUT[((j + b) * 16 + i + a) * 2 + k]!;
        return (v(0, 0) * (1 - s) + v(1, 0) * s) * (1 - t) + (v(0, 1) * (1 - s) + v(1, 1) * s) * t;
    };
    return [of(0), of(1)];
}

/** `brdf_ggx` and `brdf_multiscatter` of `brdf.wgsl` times the cosine, on a surface that faces +z. */
function highlight(l: Rgb, v: Rgb, roughness: number, f0: number): number {
    if (l[2] <= 0) return 0;
    const h = unit([l[0] + v[0], l[1] + v[1], l[2] + v[2]]), a2 = roughness ** 4, vh = dot(v, h);
    const smith = (x: number) => Math.sqrt(a2 + (1 - a2) * x * x);
    const fresnel = 2 ** ((-5.55473 * vh - 6.98316) * vh);
    const single = ((f0 * (1 - fresnel) + fresnel) * 0.5 * a2) / (l[2] * smith(v[2]) + v[2] * smith(l[2])) / (Math.PI * (h[2] * h[2] * (a2 - 1) + 1) ** 2);
    const [ev, el] = [dfg(roughness, v[2]), dfg(roughness, l[2])];
    const [mv, ml] = [1 - ev[0] - ev[1], 1 - el[0] - el[1]], average = f0 + (1 - f0) * 0.047619;
    const more = ((f0 * ev[0] + ev[1]) * (f0 * el[0] + el[1]) * average) / (1 - mv * ml * average + 1e-6);
    return (single + more * mv * ml) * l[2];
}

interface Panel { at: Rgb; to?: Rgb; width: number; height: number }

/** What of a panel's own light `of` sends on from the origin: a grid of `n` x `n` lamps over it. */
function grid({ at, to = [0, 0, 0], width, height }: Panel, n: number, of: (l: Rgb) => number): number {
    const back = unit([at[0] - to[0], at[1] - to[1], at[2] - to[2]]), side = unit(cross([0, 1, 0], back)), up = cross(back, side);
    let sum = 0;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const x = ((i + 0.5) / n - 0.5) * width, y = ((j + 0.5) / n - 0.5) * height;
        const p: Rgb = [at[0] + side[0] * x + up[0] * y, at[1] + side[1] * x + up[1] * y, at[2] + side[2] * x + up[2] * y];
        const far = Math.hypot(...p), l: Rgb = [p[0] / far, p[1] / far, p[2] / far];
        sum += (of(l) * Math.max(dot(l, back), 0)) / (far * far);
    }
    return (sum * width * height) / (n * n);
}
/** The same of a highlight, with the lamps as thick as it is bright: a sharp one falls between those of a grid. */
function crowd({ at, to = [0, 0, 0], width, height }: Panel, v: Rgb, roughness: number, f0: number): number {
    const back = unit([at[0] - to[0], at[1] - to[1], at[2] - to[2]]), side = unit(cross([0, 1, 0], back)), up = cross(back, side);
    const n = 1 << 16, a2 = roughness ** 4;
    let sum = 0;
    for (let i = 0; i < n; i++) {
        const u = (i + 0.5) / n, turn = i * 2.399963229728653, slope = Math.sqrt((a2 * u) / (1 - u));
        const h = unit([slope * Math.cos(turn), slope * Math.sin(turn), 1]), vh = dot(v, h);
        const l: Rgb = [2 * vh * h[0] - v[0], 2 * vh * h[1] - v[1], 2 * vh * h[2] - v[2]];
        const far = dot(at, back) / dot(l, back);
        if (vh <= 0 || l[2] <= 0 || far <= 0) continue;
        const q: Rgb = [l[0] * far - at[0], l[1] * far - at[1], l[2] * far - at[2]];
        if (Math.abs(dot(q, side)) > width / 2 || Math.abs(dot(q, up)) > height / 2) continue;
        sum += highlight(l, v, roughness, f0) / ((a2 * h[2]) / (Math.PI * (h[2] * h[2] * (a2 - 1) + 1) ** 2 * 4 * vh)) / n;
    }
    return sum;
}
const radiance = ({ at, to = [0, 0, 0], width, height }: Panel) => {
    const away = Math.hypot(at[0] - to[0], at[1] - to[1], at[2] - to[2]), x = width / 2 / away, y = height / 2 / away;
    return Math.PI / 2 / ((x / Math.hypot(1, x)) * Math.atan(y / Math.hypot(1, x)) + (y / Math.hypot(1, y)) * Math.atan(x / Math.hypot(1, y)));
};
const softBox = ({ at, to = [0, 0, 0], width, height }: Panel, intensity: number, more: Partial<SoftBoxLight3D> = {}): SoftBoxLight3D => ({ type: "softBox", position: at, target: to, width, height, intensity, ...more });

/** A panel around the way a view at `degrees` is mirrored, turned `off` radians from it, `up` or down and `aside`. */
function mirrored(degrees: number, up: number, aside: number, away: number, width: number, height: number): Panel {
    const turn = rad(degrees) - up, flat = Math.cos(aside);
    return { at: [-Math.sin(turn) * flat * away, Math.sin(aside) * away, Math.cos(turn) * flat * away], width, height };
}

describe.skipIf(!adapter)("a soft box", { timeout: 600_000 }, () => {
    /** What a plate at the origin facing +z sends to a camera `degrees` off its normal. */
    const plate = (light: SoftBoxLight3D | SoftBoxLight3D[] | LampLight3D[], degrees: number, material: Partial<LitMaterial3D>) => {
        const scene = new Scene3D().orthographic({ position: [Math.sin(rad(degrees)) * 9, 0, Math.cos(rad(degrees)) * 9], target: [0, 0, 0], frustumHeight: 0.001 }).tone({ mapping: "none" });
        for (const l of [light].flat()) scene.light(l);
        return scene.draw(new Graphics3D().plane({ width: 1, height: 1, material: Mat.lit({ fill: "#ffffff", ...material }) }));
    };
    const middle = (px: Uint8Array, k = 0) => linear(px[((N / 2) * N + N / 2) * 4 + k]!);

    it("shows in a surface as so many lamps over it would, of any roughness, seen from any side", async () => {
        const one = lab(N);
        // The two ways to count lamps agree where a grid can tell.
        expect(crowd(mirrored(60, 0.2, 0, 1, 0.4, 0.4), [Math.sin(rad(60)), 0, 0.5], 0.4, 0.04) / grid(mirrored(60, 0.2, 0, 1, 0.4, 0.4), 200, (l) => highlight(l, [Math.sin(rad(60)), 0, 0.5], 0.4, 0.04))).toBeCloseTo(1, 1.7);
        const worst = { of: 0, at: "" };
        const table: string[] = [];
        for (const degrees of [0, 30, 60, 75, 85]) for (const roughness of [0.0525, 0.1, 0.25, 0.4, 0.6, 0.8, 1]) {
            const v: Rgb = [Math.sin(rad(degrees)), 0, Math.cos(rad(degrees))];
            const most = [0, 0];
            for (const [k, f0] of [1, 0.04].entries()) {
                const whole = f0 * dfg(roughness, v[2])[0] + dfg(roughness, v[2])[1];
                for (const panel of [mirrored(degrees, 0, 0, 1, 0.2, 0.3), mirrored(degrees, 0.2, 0, 1, 0.4, 0.4), mirrored(degrees, 0.5, 0, 1, 0.8, 0.6), mirrored(degrees, 0.1, 0.3, 1, 0.5, 0.5), mirrored(degrees, 0.3, 0, 0.3, 1.5, 1), mirrored(degrees, 0.05, 0.05, 12, 1.5, 3)]) {
                    const truth = roughness < 0.4 ? crowd(panel, v, roughness, f0) : grid(panel, 200, (l) => highlight(l, v, roughness, f0));
                    // Bright enough to tell, and not past white.
                    const scale = Math.min(0.5 / Math.max(truth, 1e-9), 0.5 / (whole * 0.1));
                    const px = await one.draw(plate(softBox(panel, scale / radiance(panel), { shadow: false }), degrees, f0 === 1 ? { metalness: 1, roughness } : { fill: "#000000", roughness }));
                    const off = Math.abs(middle(px) / scale - truth) / whole;
                    most[k] = Math.max(most[k]!, off);
                    if (off > worst.of) Object.assign(worst, { of: off, at: `${degrees} deg, roughness ${roughness}, F0 ${f0}, ${JSON.stringify(panel)}: ${middle(px) / scale} for ${truth}` });
                }
            }
            table.push(`${degrees}/${roughness}: ${most.map((v) => (100 * v).toFixed(1)).join(" ")}`);
        }
        if (process.env.MS_REPORT) process.stderr.write(`${table.join("\n")}\n${JSON.stringify(worst)}\n`);
        expect(worst.of, worst.at).toBeLessThan(0.05);
        one.free();
    });

    it("lights a matt surface as so many lamps over it would, where part of it is under the horizon too", async () => {
        const one = lab(N);
        for (const panel of [
            { at: [0, 0, 1], width: 0.5, height: 0.5 }, { at: [0.9, 0, 0.3], width: 1, height: 1 }, { at: [1, 0.2, 0.05], width: 0.6, height: 0.9 }, { at: [0.2, 0, 0.1], width: 0.5, height: 0.3 },
            { at: [3, 1, 6], to: [2, 0, 0], width: 3, height: 1 }, { at: [0.5, 0, -0.1], width: 0.8, height: 0.4 },
        ] satisfies Panel[]) {
            const truth = grid(panel, 400, (l) => Math.max(l[2], 0) / Math.PI);
            const px = await one.draw(plate(softBox(panel, 0.5 / truth / radiance(panel), { shadow: false }), 0, { roughness: 1, ior: 1 }));
            expect(middle(px) / 0.5, JSON.stringify(panel)).toBeCloseTo(1, 1.5);
        }
        one.free();
    });

    /** A panel as 12 x 12 lamps, as many scenes as that takes. */
    const lamps = ({ at, to = [0, 0, 0], width, height }: Panel, intensity: number) => {
        const back = unit([at[0] - to[0], at[1] - to[1], at[2] - to[2]]), side = unit(cross([0, 1, 0], back)), up = cross(back, side), n = 12;
        const all = Array.from({ length: n * n }, (_, k) => {
            const x = (((k % n) + 0.5) / n - 0.5) * width, y = ((Math.floor(k / n) + 0.5) / n - 0.5) * height;
            const position: Rgb = [at[0] + side[0] * x + up[0] * y, at[1] + side[1] * x + up[1] * y, at[2] + side[2] * x + up[2] * y];
            const shines = (intensity * radiance({ at, to, width, height }) * Math.max(dot(unit(position), back), 0) * width * height) / (n * n * Math.PI);
            return { type: "lamp" as const, position, intensity: shines, shadow: false };
        });
        return Array.from({ length: 9 }, (_, k) => all.slice(k * 16, k * 16 + 16));
    };

    it("shows in lacquer, brushed metal, a thin film and velvet as so many lamps do", async () => {
        const one = lab(N);
        const off: Record<string, number> = {};
        for (const [name, material, allowed] of [
            ["coat", { fill: "#802020", roughness: 0.6, coat: { amount: 1, roughness: 0.3 } }, 0.05],
            ["coated metal", { metalness: 1, roughness: 0.6, coat: { amount: 1, roughness: 0.3 } }, 0.05],
            ["brushed", { metalness: 1, roughness: 0.4, brushed: { amount: 0.6 } }, 0.2],
            ["brushed the other way", { metalness: 1, roughness: 0.4, brushed: { amount: 0.6, angle: 90 } }, 0.2],
            ["film", { metalness: 1, roughness: 0.35, film: { amount: 1, thickness: 400 } }, 0.08],
            ["sheen", { fill: "#101010", roughness: 1, sheen: { amount: 1, color: "#ffffff", roughness: 0.6 } }, 0.35],
        ] as [string, Partial<LitMaterial3D>, number][]) {
            for (const degrees of [20, 60]) for (const panel of [mirrored(degrees, 0, 0, 1, 0.5, 0.4), mirrored(degrees, 0.35, 0.2, 1, 0.5, 0.8)]) {
                // As bright as it goes without being past white, each time.
                const bright = async (lights: (much: number) => SoftBoxLight3D | LampLight3D[]) => {
                    let much = 1;
                    const seen = async () => { const px = await one.draw(plate(lights(much), degrees, material)); return [0, 1, 2].map((k) => middle(px, k)); };
                    for (let i = 0; i < 9 && Math.max(...(await seen())) > 0.9; i++) much /= 3;
                    for (let i = 0; i < 2; i++) much *= Math.min(0.8 / Math.max(...(await seen()), 1e-3), 100);
                    return (await seen()).map((v) => v / much);
                };
                const mine = await bright((much) => softBox(panel, much, { shadow: false })), truth = [0, 0, 0];
                for (const part of lamps(panel, 1)) (await bright((much) => part.map((l) => ({ ...l, intensity: l.intensity * much })))).forEach((v, k) => (truth[k]! += v));
                const apart = Math.max(...mine.map((v, k) => Math.abs(v - truth[k]!))) / Math.max(...truth);
                off[`${name} ${degrees} ${panel.height}`] = apart;
                if (!process.env.MS_REPORT) expect(apart, `${name}, ${degrees} deg: ${mine} for ${truth}`).toBeLessThan(allowed);
            }
        }
        if (process.env.MS_REPORT) process.stderr.write(`${JSON.stringify(off)}\n`);
        one.free();
    });

    it("is a lamp to whatever it lights, where it is small and far", async () => {
        const one = lab(N);
        const at: Rgb = [3, 4, 5], away = Math.hypot(...at);
        const surface = "fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(0.8, 0.4, 0.2); s.roughness = 0.6; return s; }";
const smoke = "fn medium(in: VolumeIn) -> Medium { return Medium(2.0, vec3f(0.8), vec3f(0.0), 0.0); }";
        const things: Record<string, (g: Graphics3D) => Graphics3D> = {
            glass: (g) => g.sphere({ radius: 1, material: Mat.lit({ roughness: 0.4, glass: { amount: 1, thickness: 0.5 } }) }),
            toon: (g) => g.sphere({ radius: 1, material: Mat.lit({ lighting: { type: "toon" }, fill: "#c04020" }) }),
            shader: (g) => g.sphere({ radius: 1, material: Mat.shader(surface) }),
            volume: (g) => g.volume({ width: 1.6, height: 1.6, depth: 1.6, material: Mat.volume(smoke, {}) }),
        };
        for (const [name, thing] of Object.entries(things)) {
            const scene = (light: Parameters<Scene3D["light"]>[0]) => new Scene3D().perspective({ position: [0, 0, 5], target: [0, 0, 0], fov: 30 }).tone({ mapping: "none" }).light(light).draw(thing(new Graphics3D()));
            const box = (await one.draw(scene({ type: "softBox", position: at, target: [0, 0, 0], width: 0.05, height: 0.05, intensity: 0.7, shadow: false }))).slice();
            const lamp = await one.draw(scene({ type: "lamp", position: at, intensity: 0.7 * away * away, shadow: false }));
            expect(Math.max(...lamp.filter((_, i) => i % 4 === 0)), name).toBeGreaterThan(20);
            const apart = lamp.map((v, i) => Math.abs(v - box[i]!));
            expect(apart.reduce((a, v) => a + v, 0) / apart.length, name).toBeLessThan(0.5);
        }
        expect(one.issues()).toEqual([]);
        one.free();
    });

    it("moves and turns without a jump, past a surface's horizon and its own edge too", async () => {
        const one = lab(N);
        const steps = 48;
        const ways: Record<string, (t: number) => SoftBoxLight3D> = {
            "slides along": (t) => softBox({ at: [2 * t - 1, 0.1, 1], to: [2 * t - 1, 0.1, 0], width: 0.6, height: 0.4 }, 0.12),
            "goes under": (t) => softBox({ at: [-1, 0, 0.8 - 1.6 * t], width: 0.8, height: 0.5 }, 0.3),
            "turns away": (t) => softBox({ at: [-0.7, 0, 0.7], to: [-0.7 + Math.cos(4 * t - 1), 0, 0.7 + Math.sin(4 * t - 1)], width: 0.6, height: 0.4 }, 0.1),
            "comes near": (t) => softBox({ at: [-0.7, 0, 0.7].map((v) => v * (1.1 - t)) as Rgb, to: [0.7, 0, -0.7], width: 0.5, height: 0.5 }, 0.1 * (1.1 - t) ** 2),
        };
        for (const [name, way] of Object.entries(ways)) for (const material of [{ metalness: 1, roughness: 0.3 }, { fill: "#808080", roughness: 0.6 }, { metalness: 1, roughness: 0.4, brushed: { amount: 1 } }]) {
            const seen: number[] = [];
            for (let i = 0; i <= steps; i++) seen.push(middle(await one.draw(plate({ ...way(i / steps), shadow: false }, 45, material))));
            const most = Math.max(...seen);
            expect(most, name).toBeGreaterThan(0.01);
            // No step stands out from the two beside it.
            const jump = seen.slice(2, -1).map((v, i) => Math.abs(v - seen[i + 1]!) - Math.max(Math.abs(seen[i + 1]! - seen[i]!), Math.abs(seen[i + 3]! - v)));
            expect(Math.max(...jump) / most, `${name}, ${JSON.stringify(material)}: ${seen.map((v) => v.toFixed(3)).join(" ")}`).toBeLessThan(0.08);
        }
        // From behind, and edge on, there is nothing.
        for (const to of [[-2, 0, 2], [-0.7, 1, 0.7]] as Rgb[]) expect(middle(await one.draw(plate(softBox({ at: [-0.7, 0, 0.7], to, width: 0.6, height: 0.4 }, 1, { shadow: false }), 45, { roughness: 0.3 })))).toBe(0);
        one.free();
    });
});

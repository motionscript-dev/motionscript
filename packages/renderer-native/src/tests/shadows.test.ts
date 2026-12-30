import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { Geo, Graphics3D, Mat, Scene3D, subframeSamples, type LightData3D, type Subframe } from "@motionscript/core";
import { adapter, lab, linear, most, sunAt } from "./lab.js";

/** Shadows against what the same scene's light does by calculation, and how still they hold. */

const N = 320;
type V3 = [number, number, number];
type Shaded = LightData3D & { size: number };
type Quality = "low" | "medium" | "high";
const white = Mat.lit({ fill: "#ffffff", roughness: 1 });
const flat: V3 = [-90, 0, 0];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v: V3): V3 => v.map((c) => c / Math.hypot(...v)) as V3;
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Each kind of light, all of them from the right, so that shadows fall along -x. */
const LIGHTS: Record<string, { light: Shaded; at: V3 }> = {
    sun: { light: { type: "sun", intensity: 0.64, size: 5 } as Shaded, at: [4, 4, 0] },
    spot: { light: { type: "spot", intensity: 0.6, angle: 45, size: 0.6 } as Shaded, at: [6, 6, 0] },
    lamp: { light: { type: "lamp", intensity: 43, size: 0.6 } as Shaded, at: [6, 6, 0] },
    // As wide as a disk of that size with as much light.
    softBox: { light: { type: "softBox", intensity: 0.6, size: 0.6 } as unknown as Shaded, at: [6, 6, 0] },
};
/** `light` shining from `at`, a scene `k` times as large. */
const placed = (light: Shaded, at: V3, shadow: boolean, k = 1) => (light.type === "sun" ? { ...light, ...sunAt(at), shadow }
    : (light as { type: string }).type === "softBox" ? { type: "softBox", intensity: light.intensity, shadow, position: at.map((c) => c * k), width: light.size * k * Math.sqrt(Math.PI / 4), height: light.size * k * Math.sqrt(Math.PI / 4) }
    : { ...light, size: light.size * k, shadow, position: at.map((c) => c * k), ...(light.type === "lamp" && { intensity: (light.intensity ?? 1) * k * k }) }) as LightData3D;
const POST = { width: 0.24, height: 3 };

/** A post on a plane from right above: 5 units from top to bottom, the post's foot half a unit from the right. */
function post(k: number, { light, at }: { light: Shaded; at: V3 }, shadow: boolean, quality: Quality = "medium"): Scene3D {
    const s = (...v: number[]) => v.map((c) => c * k) as V3;
    const g = new Graphics3D()
        .plane({ width: 20 * k, height: 20 * k, rotation: flat, material: white })
        .box({ width: POST.width * k, height: POST.height * k, depth: POST.width * k, position: s(0, POST.height / 2, 0), material: white });
    return new Scene3D()
        .orthographic({ position: s(-2, 30, 0), target: s(-2, 0, 0), up: [0, 0, -1], frustumHeight: 5 * k } as never)
        .tone({ mapping: "none" })
        .shadows({ quality })
        .light(placed(light, at, shadow, k))
        .draw(g);
}
const world = (x: number, y: number): [number, number] => [((x + 0.5) / N) * 5 - 4.5, ((y + 0.5) / N) * 5 - 2.5];

/** How much of the light a point of the plane sees past the post. */
function seen(x: number, z: number, { light, at }: { light: Shaded; at: V3 }): number {
    const sun = light.type === "sun";
    const way: V3 = sun ? at : [at[0] - x, at[1], at[2] - z];
    const to = unit(way);
    const r = sun ? Math.tan((light.size * Math.PI) / 360) : light.size / 2 / Math.hypot(...way);
    const a = unit(cross(to, [0, 0, 1])), b = cross(to, a);
    const half: V3 = [POST.width / 2, POST.height / 2, POST.width / 2];
    let open = 0;
    const rays = 128;
    for (let i = 0; i < rays; i++) {
        const q = r * Math.sqrt((i + 0.5) / rays), t = i * 2.399963;
        let near = 0, far = Infinity;
        for (let c = 0; c < 3; c++) {
            const d = to[c]! + q * (Math.cos(t) * a[c]! + Math.sin(t) * b[c]!), p = [x, -half[1], z][c]!;
            const one = (-half[c]! - p) / d, two = (half[c]! - p) / d;
            near = Math.max(near, Math.min(one, two));
            far = Math.min(far, Math.max(one, two));
        }
        if (far <= near) open++;
    }
    return open / rays;
}

/** Where a shadow lies along a line across it, and how wide it blurs, in the plane's units. */
function across(light: (z: number) => number): { middle: number; dark: number; blur: number } {
    let sum = 0, first = 0, second = 0;
    const step = 5 / N;
    for (let i = 0; i < N; i++) {
        const z = world(0, i)[1], d = Math.max(1 - light(z) - 0.01, 0);
        sum += d; first += d * z; second += d * z * z;
    }
    const middle = first / sum;
    // Of a box and a disk laid over one another the variances add up: what the post's own width leaves is the blur's.
    const variance = second / sum - middle * middle - POST.width ** 2 / 12;
    return { middle, dark: sum * step, blur: 4 * Math.sqrt(Math.max(variance, 0)) };
}

const shares = (dark: Uint8Array, lit: Uint8Array, n = N) => Float32Array.from({ length: n * n }, (_, i) => (lit[i * 4]! > 4 ? Math.min(linear(dark[i * 4]!) / linear(lit[i * 4]!), 1) : 1));
const apart = (a: ArrayLike<number>, b: ArrayLike<number>) => Math.sqrt(Array.from(a, (v, i) => (v - b[i]!) ** 2).reduce((s, v) => s + v, 0) / a.length);

/** `scene` as an export's `count` samples draw it, in linear light. */
async function sampled(one: ReturnType<typeof lab>, scene: () => Scene3D, count = 16): Promise<Float32Array> {
    const sum = new Float32Array(N * N);
    for (const s of subframeSamples(count) as Subframe[]) {
        const px = await one.draw(scene(), {}, undefined, s, count);
        for (let i = 0; i < sum.length; i++) sum[i] += linear(px[i * 4]!) / count;
    }
    return sum;
}

describe.skipIf(!adapter)("shadows", { timeout: 180_000 }, () => {
    for (const [name, from] of Object.entries(LIGHTS)) {
        it(`of a ${name} lie where they fall, and blur as wide as it is`, async () => {
            const one = lab(N);
            for (const quality of ["medium", "high"] as const) {
                const share = shares(await one.draw(post(1, from, true, quality)), await one.draw(post(1, from, false, quality)));
                // A ray past the post at these heights lands here.
                for (const height of [0.5, 1.25, 2]) {
                    const x = name === "sun" ? -height : -(6 * height) / (6 - height);
                    const column = Math.round(((x + 4.5) / 5) * N - 0.5);
                    const drawn = across((z) => share[Math.round(((z + 2.5) / 5) * N - 0.5) * N + column]!);
                    const real = across((z) => seen(world(column, 0)[0], z, from));
                    expect(Math.abs(drawn.middle), `${quality} ${height}`).toBeLessThan(0.02);
                    expect(drawn.dark / real.dark, `${quality} ${height}`).toBeGreaterThan(0.85);
                    expect(drawn.dark / real.dark, `${quality} ${height}`).toBeLessThan(1.15);
                    expect(Math.abs(drawn.blur - real.blur), `${quality} ${height}: ${drawn.blur} for ${real.blur}`).toBeLessThan(0.04 + 0.2 * real.blur);
                }
            }
            expect(one.issues()).toEqual([]);
            one.free();
        });
    }

    it("are the same in a scene of any scale", async () => {
        const one = lab(N);
        for (const from of Object.values(LIGHTS)) {
            const lit = await one.draw(post(1, from, false));
            const share = shares(await one.draw(post(1, from, true)), lit);
            for (const k of [0.1, 100]) {
                const other = shares(await one.draw(post(k, from, true)), await one.draw(post(k, from, false)));
                // The maps' own widths come in steps, so texels may lie elsewhere.
                expect(apart(share, other), `${from.light.type} x ${k}`).toBeLessThan(0.02);
            }
        }
        one.free();
    });

    it("begin where a box stands, whichever way the light comes", async () => {
        const one = lab(N);
        for (const [x, y] of [[1, 0.25], [1, 1], [0.7, 2]] as const) for (const quality of ["low", "medium", "high"] as const) {
            // Seen from the shadow's side: below the box's edge is what it stands on.
            const scene = (shadow: boolean) => new Scene3D()
                .orthographic({ position: [-10, 4, 0], target: [0, 0.5, 0], frustumHeight: 3 })
                .tone({ mapping: "none" }).shadows({ quality })
                .light({ type: "sun", intensity: 0.64, size: 2, shadow, ...sunAt([x, y, 0]) })
                .draw(new Graphics3D().plane({ width: 40, height: 40, rotation: flat, material: white }).box({ width: 1, height: 1, depth: 1.6, position: [0, 0.5, 0], material: Mat.lit({ fill: "#000000", roughness: 1 }) }));
            const px = await one.draw(scene(true)), lit = await one.draw(scene(false));
            for (let column = N * 0.3; column < N * 0.7; column += 3) {
                // Down the box's black face to the plane, past the pixel they share.
                const c = Math.round(column);
                let row = Math.round(N * 0.5);
                while (row < N && lit[(row * N + c) * 4]! < 40) row++;
                for (let i = 2; i < 6; i++) expect(px[((row + i) * N + c) * 4], `${quality}, sun ${x} ${y}, column ${c}, ${i} below`).toBeLessThan(10);
            }
        }
        one.free();
    });

    it("end in a straight line on a wall the sun grazes, however far the floor goes on", async () => {
        const one = lab(600);
        const box = (width: number, height: number, depth: number, x: number, y: number, z: number) => ({ width, height, depth, position: [x, y, z] as [number, number, number], material: white });
        const floor = { width: 40, height: 40, rotation: flat, material: white };
        const corners = Float32Array.from({ length: 24 }, (_, i) => [((i / 3) & 1) * 40 - 20, (((i / 3) >> 1) & 1) * 0.1 - 0.1, ((i / 3) >> 2) * 40 - 20][i % 3]!);
        const slab = Geo.buffer({ position: corners, normal: Float32Array.from({ length: 24 }, (_, i) => (i % 3 === 1 ? 1 : 0)), index: [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]].flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]) });
        const floors: Record<string, (g: Graphics3D) => Graphics3D> = {
            "a sheet": (g) => g.plane(floor),
            "a box": (g) => g.box(box(40, 0.1, 40, 0, -0.05, 0)),
            "a box that came as a mesh": (g) => g.mesh(slab, { material: white }),
        };
        for (const [name, lay] of Object.entries(floors)) {
            const scene = (shadow: boolean) => new Scene3D().orthographic({ position: [0, 0.3, 5], target: [0, 0.3, 0], frustumHeight: 0.5 }).tone({ mapping: "none" }).shadows()
                .light({ type: "sun", orbit: 40, elevation: 48, intensity: 0.64, shadow })
                // A wall with a board over it that stands out a little.
                .draw(lay(new Graphics3D()).box(box(1, 0.6, 0.4, 0, 0.3, 0)).box(box(1, 0.1, 0.05, 0, 0.55, 0.225)));
            const share = shares(await one.draw(scene(true)), await one.draw(scene(false)), 600);
            const dark = Array.from({ length: 300 }, (_, x) => { let sum = 0; for (let y = 100; y < 560; y++) sum += 1 - share[y * 600 + x + 150]!; return sum; });
            const middle = dark.reduce((a, b) => a + b) / dark.length;
            expect(middle, name).toBeGreaterThan(20);
            expect(Math.max(...dark.map((v) => Math.abs(v - middle))), name).toBeLessThan(0.7);
        }
        one.free();
    });

    it("leave a round shape clean up to where it turns from the light", async () => {
        const one = lab(N);
        for (const { light } of Object.values(LIGHTS)) for (const at of [[4, 0.6, 1], [4, 4, 4], [0.5, 6, -3]] as V3[]) {
            const scene = (shadow: boolean) => new Scene3D()
                .orthographic({ position: [0, 0, 10], target: [0, 0, 0], frustumHeight: 2.2 })
                .tone({ mapping: "none" }).shadows()
                .light(placed(light, at, shadow))
                .draw(new Graphics3D().sphere({ radius: 1, segments: 48, material: white }).plane({ width: 40, height: 40, rotation: flat, position: [0, -1, 0], material: white }));
            const share = shares(await one.draw(scene(true)), await one.draw(scene(false)));
            for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
                const p: V3 = [((x + 0.5) / N - 0.5) * 2.2, (0.5 - (y + 0.5) / N) * 2.2, 0];
                const q = p[0] ** 2 + p[1] ** 2;
                if (q > 0.96) continue;
                p[2] = Math.sqrt(1 - q);
                const way: V3 = light.type === "sun" ? at : (at.map((c, i) => c - p[i]!) as V3);
                if (dot(p, unit(way)) > 0.12) expect(share[y * N + x], `${light.type} from ${at}, at ${p}`).toBeGreaterThan(0.9);
            }
        }
        one.free();
    });

    it("hold still while the camera pans and what casts them turns", async () => {
        const one = lab(N);
        const scene = (pan: number, turn: number, shadow: boolean, back = 1) => new Scene3D()
            .perspective({ position: [pan, 5 * back, 9 * back], target: [pan, 0, 0], fov: 40 })
            .tone({ mapping: "none" }).shadows()
            .light({ type: "sun", intensity: 0.64, size: 2, shadow, ...sunAt([3, 5, 2]) })
            .draw(new Graphics3D().plane({ width: 400, height: 400, rotation: flat, material: white }).box({ width: 1, height: 2, depth: 1, position: [0, 1, 0], rotation: [0, turn, 0], material: white }));
        // How much of the plane is dark, and around where: smooth under both, and jumping where texels or maps would.
        const track = async (of: (i: number) => readonly [number, number, number?]) => {
            const all: { x: number; z: number; dark: number }[] = [];
            for (let i = 0; i < 24; i++) {
                const [pan, turn, back] = of(i);
                const share = shares(await one.draw(scene(pan, turn, true, back)), await one.draw(scene(pan, turn, false, back)));
                let dark = 0, x = 0, z = 0;
                share.forEach((v, p) => { const d = 1 - v; dark += d; x += d * (p % N); z += d * Math.floor(p / N); });
                all.push({ x: x / dark, z: z / dark, dark });
            }
            // Off the straight line between the frames before and after.
            for (let i = 1; i < all.length - 1; i++) for (const k of ["x", "z"] as const) expect(Math.abs(all[i]![k] - (all[i - 1]![k] + all[i + 1]![k]) / 2), `${k} at ${i}`).toBeLessThan(0.2);
            for (let i = 1; i < all.length - 1; i++) expect(Math.abs(all[i]!.dark - (all[i - 1]!.dark + all[i + 1]!.dark) / 2), `size at ${i}`).toBeLessThan(5 + 0.01 * all[i]!.dark);
        };
        await track((i) => [i * 0.013, 20]);
        await track((i) => [0, i * 0.7]);
        // The maps change size on the way, and there are fewer of them.
        await track((i) => [0, 20, 1.03 ** i]);
        await track((i) => [0, 20, 3 * 1.03 ** i]);
        one.free();
    });

    it("are as wide in a preview as in an export of 16 samples", async () => {
        const one = lab(N);
        for (const from of Object.values(LIGHTS)) {
            const lit = Float32Array.from(await one.draw(post(1, from, false))).filter((_, i) => i % 4 === 0).map(linear);
            const preview = Float32Array.from(await one.draw(post(1, from, true))).filter((_, i) => i % 4 === 0).map((v, i) => linear(v) / Math.max(lit[i]!, 1e-6));
            const exported = (await sampled(one, () => post(1, from, true))).map((v, i) => v / Math.max(lit[i]!, 1e-6));
            for (const height of [0.5, 1.25, 2]) {
                const x = from.light.type === "sun" ? -height : -(6 * height) / (6 - height);
                const column = Math.round(((x + 4.5) / 5) * N - 0.5);
                const [a, b] = [preview, exported].map((v) => across((z) => Math.min(v[Math.round(((z + 2.5) / 5) * N - 0.5) * N + column]!, 1)));
                expect(Math.abs(a!.middle - b!.middle), `${from.light.type} ${height}`).toBeLessThan(0.03);
                expect(Math.abs(a!.dark / b!.dark - 1), `${from.light.type} ${height}`).toBeLessThan(0.12);
                expect(Math.abs(a!.blur - b!.blur), `${from.light.type} ${height}: ${a!.blur} for ${b!.blur}`).toBeLessThan(0.04 + 0.2 * b!.blur);
            }
        }
        one.free();
    });

    it("of what stands close to a lamp are whole in a preview", async () => {
        const one = lab(N);
        const ball = (shadow: boolean, away: number) => new Scene3D()
            .orthographic({ position: [6, 0, 6], target: [0, 0, 0], frustumHeight: 3 })
            .tone({ mapping: "none" }).shadows()
            .light({ type: "lamp", intensity: 0.12, position: [0, 0, 0.2 + away], shadow })
            .draw(new Graphics3D().plane({ width: 6, height: 6, material: white }).sphere({ radius: 0.12, position: [0, 0, 0.2], material: Mat.lit({ fill: "#000000", roughness: 1 }) }));
        for (const away of [0.2, 0.3, 0.5]) {
            const lit = Float32Array.from(await one.draw(ball(false, away))).filter((_, i) => i % 4 === 0).map(linear);
            const of = (v: Float32Array) => v.map((light, i) => (lit[i]! > 0.02 ? Math.min(light / lit[i]!, 1) : 1));
            const preview = of(Float32Array.from(await one.draw(ball(true, away))).filter((_, i) => i % 4 === 0).map(linear));
            const exported = of(await sampled(one, () => ball(true, away), 64));
            // A whole page a step of a byte darker is no shadow.
            const dark = (v: Float32Array) => v.reduce((s, x) => s + Math.max(1 - x - 0.02, 0), 0);
            expect(dark(preview) / dark(exported), `${away} away`).toBeGreaterThan(0.9);
            expect(dark(preview) / dark(exported), `${away} away`).toBeLessThan(1.1);
            expect(apart(preview, exported), `${away} away`).toBeLessThan(0.03);
        }
        one.free();
    });

    /** What this process holds, in MiB: a Mac leaves a GPU's textures out of the resident size. */
    const held = () => {
        if (process.platform !== "darwin") return process.memoryUsage().rss / 2 ** 20;
        const [, much, unit] = /Footprint: ([\d.]+) (KB|MB|GB)/.exec(execFileSync("footprint", ["-p", `${process.pid}`], { encoding: "utf8" }))!;
        return Number(much) * { KB: 1 / 1024, MB: 1, GB: 1024 }[unit as "MB"];
    };

    /** A ground so large, with things so far apart on it, that a sun takes three maps where `near`, and one from far above. */
    const large = (near: boolean, size = 2) => new Scene3D()
        .perspective(near ? { position: [0, 2, 8], target: [0, 0.5, 0], fov: 45 } : { position: [0, 900, 1], target: [0, 0, 0], fov: 45 })
        .tone({ mapping: "none" }).shadows()
        .light({ type: "sun", intensity: 0.64, size, shadow: true, ...sunAt([3, 4, 2]) })
        .draw(new Graphics3D().plane({ width: 600, height: 600, rotation: flat, material: white }).box({ position: [0, 0.5, 0], material: white }).box({ position: [280, 0.5, -280], material: white }).box({ position: [-280, 0.5, -280], material: white }));

    it("take as many maps as a scene needs, and let go of the others", async () => {
        const one = lab(N);
        const maps = async (scene: Scene3D) => { await one.draw(scene); return one.passes().filter((p) => p === "r3d-shadow").length; };
        expect(await maps(post(1, LIGHTS.sun!, true))).toBe(1);
        expect(await maps(post(1, LIGHTS.sun!, false))).toBe(0);
        expect(await maps(post(1, LIGHTS.spot!, true))).toBe(1);
        expect(await maps(post(1, LIGHTS.lamp!, true))).toBe(6);
        // One soft box over what stands in its light, however far to its sides.
        expect(await maps(post(1, LIGHTS.softBox!, true))).toBe(1);
        expect(await maps(post(1, LIGHTS.softBox!, false))).toBe(0);
        expect(await maps(post(1, { ...LIGHTS.softBox!, at: [0.6, 1, 0] }, true))).toBe(1);
        // Nothing in front of it, and a lamp whose light ends before anything.
        expect(await maps(new Scene3D().shadows().light({ type: "softBox", position: [0, 4, 0], target: [0, 9, 0] }).draw(new Graphics3D().box({ material: white })))).toBe(0);
        const ends = (distance: number) => new Scene3D().shadows().light({ type: "lamp", position: [0, 4, 0], distance }).draw(new Graphics3D().box({ material: white }));
        expect(await maps(ends(3))).toBe(0);
        expect(await maps(ends(4))).toBe(6);
        expect(await maps(large(true))).toBe(3);
        expect(await maps(large(false))).toBe(1);
        // The ground alone takes none: past what stands on it all is lit.
        expect(await maps(new Scene3D().perspective({ position: [0, 2, 8], target: [0, 0.5, 0], fov: 45 }).shadows().light({ type: "sun", shadow: true, ...sunAt([3, 4, 2]) }).draw(new Graphics3D().plane({ width: 600, height: 600, rotation: flat, material: white }).box({ position: [0, 0.5, 0], material: white })))).toBe(1);
        // Kept, these would come to 5 GiB.
        const before = held();
        for (let i = 0; i < 40; i++) await maps(large(i % 2 === 0));
        expect(held() - before).toBeLessThan(700);
        one.free();
    });

    it("are the same whichever frame was drawn before", async () => {
        const one = lab(N);
        const scenes = [() => large(true), () => post(1, LIGHTS.lamp!, true), () => large(false), () => post(1, LIGHTS.sun!, true, "low"), () => post(1, LIGHTS.spot!, true, "high")];
        const first: Uint8Array[] = [];
        for (const s of scenes) first.push(Uint8Array.from(await one.draw(s())));
        for (const i of [3, 0, 4, 2, 1, 0]) expect(most(first[i]!, await one.draw(scenes[i]!())), `scene ${i}`).toBe(0);
        one.free();
    });

    it("don't change with a host's own view", async () => {
        const one = lab(N);
        // By whole pixels to the side: the same picture, moved.
        const moved = async (pixels: number) => {
            const x = (pixels * 5) / N;
            // No grain, which stays with the picture.
            const scene = large(true, 0);
            (scene.ops() as { kind: string; shot?: number }[]).find((o) => o.kind === "camera")!.shot = 1;
            return one.draw(scene.orthographic({ position: [x, 30, 0], target: [x, 0, 0], up: [0, 0, -1], frustumHeight: 5 } as never));
        };
        const a = await moved(0), b = await moved(40);
        for (let y = 0; y < N; y += 3) for (let x = 0; x < N - 40; x += 3) expect(Math.abs(a[(y * N + x + 40) * 4]! - b[(y * N + x) * 4]!)).toBeLessThanOrEqual(3);
        one.free();
    });

    it("go to the lights that ask for one, the strongest first, and say who got none", async () => {
        const one = lab(N);
        const scene = (asked: number) => {
            const s = post(1, LIGHTS.sun!, true);
            for (let i = 0; i < asked; i++) s.light({ type: "spot", intensity: 0.01 * (i + 1), angle: 40, shadow: true, position: [i - 2, 5, 3] });
            return s;
        };
        await one.draw(scene(3));
        expect(one.issues()).toEqual([]);
        await one.draw(scene(6));
        expect(one.passes().filter((p) => p === "r3d-shadow").length).toBe(4);
        expect(one.issues().map((i) => i.message).join()).toMatch(/the 3 weakest cast none/);
        one.free();
    });
});

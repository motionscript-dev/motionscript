import { Env, Graphics3D, Mask, Mat, Post, Scene3D, Solid, type Geometry3D, type Material3D } from "@motionscript/core";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, grey, lab, linear, most, type Rgb } from "./lab.js";

/** Bounced light and reflections by rays: against scenes whose light is known, and the same however a frame was reached. */

const walls = (g: Graphics3D, of: (wall: string) => Material3D, open?: string) => {
    const wall = (name: string, size: Rgb, position: Rgb) => (name === open ? g : g.box({ width: size[0], height: size[1], depth: size[2], position, material: of(name) }));
    wall("floor", [4.4, 0.2, 4.4], [0, -2.1, 0]);
    wall("ceiling", [4.4, 0.2, 4.4], [0, 2.1, 0]);
    wall("left", [0.2, 4, 4], [-2.1, 0, 0]);
    wall("right", [0.2, 4, 4], [2.1, 0, 0]);
    wall("back", [4, 4, 0.2], [0, 0, -2.1]);
    return wall("front", [4, 4, 0.2], [0, 0, 2.1]);
};
const inside = (g: Graphics3D, sky = 0, x = 0) => new Scene3D().perspective({ position: [x, 0, 1.8], target: [x, 0, -2], fov: 70 }).tone({ mapping: null }).indirect({ rays: true }).environment(sky ? grey(sky) : null).draw(g);
const matt = (fill: string, more: object = {}) => Mat.lit({ fill, roughness: 1, ior: 1, ...more } as never);

const at = (px: Uint8Array, u: number, v: number, size = Math.sqrt(px.length / 4)): Rgb => {
    const i = (Math.floor(v * size) * size + Math.floor(u * size)) * 4;
    return [linear(px[i]!), linear(px[i + 1]!), linear(px[i + 2]!)];
};

describe.skipIf(!adapter)("bounced light by rays", () => {
    const one = adapter ? lab() : null!;
    afterAll(() => one?.free());

    it("a closed room that glows is as bright as all its bounces make it", async () => {
        // Half of what falls on a wall comes back: 0.1 of its own, and as much again of the rest.
        const px = await one.draw(inside(walls(new Graphics3D(), () => matt("#bcbcbc", { emission: "#ffffff", emissionStrength: 0.1 }))));
        expect(one.issues()).toEqual([]);
        for (const [u, v] of [[0.5, 0.5], [0.1, 0.5], [0.5, 0.9], [0.3, 0.3]] as const) expect(at(px, u, v)[1], `${u}, ${v}`).toBeCloseTo(0.2, 1.9);
    });

    it("no light comes through the walls of a dark room, and what is behind the camera colours it", async () => {
        const dark = await one.draw(inside(walls(new Graphics3D(), () => matt("#ffffff")), 0.8));
        expect(Math.max(...dark.filter((_, i) => i % 4 < 3))).toBeLessThan(6);
        const open = await one.draw(inside(walls(new Graphics3D(), () => matt("#ffffff"), "front"), 0.8));
        expect(at(open, 0.5, 0.5)[1]).toBeGreaterThan(0.2);
        const red = await one.draw(inside(walls(new Graphics3D(), (name) => (name === "front" ? matt("#000000", { emission: "#ff0000" }) : matt("#ffffff")))));
        const [r, g] = at(red, 0.5, 0.5);
        expect(r).toBeGreaterThan(0.2);
        expect(g).toBeLessThan(0.01);
    });

    it("is one picture however it was reached, and stays where it is as the camera passes", async () => {
        const room = (x: number) => inside(walls(new Graphics3D(), (name) => matt(name === "left" ? "#c04030" : "#d0d0d0"), "front").sphere({ radius: 0.5, position: [0.6, -1.5, -1], material: matt("#ffffff") }), 0.8, x);
        const first = await one.draw(room(0));
        const beside = await one.draw(room(0.01));
        await one.draw(room(0.3));
        expect(most(first, await one.draw(room(0)))).toBe(0);
        const off = first.map((v, i) => Math.abs(v - beside[i]!)).sort();
        expect(off[Math.floor(off.length * 0.95)]).toBeLessThanOrEqual(1);
    });

    it("a scene without them has no pass of theirs", async () => {
        await one.draw(new Scene3D().perspective({ position: [0, 0, 4], fov: 50 }).environment(Env.studio()).indirect(true).draw(new Graphics3D().sphere({ radius: 1 })));
        expect(one.passes().filter((p) => p.includes("spots"))).toEqual([]);
    });
});

describe.skipIf(!adapter)("reflections by rays", () => {
    const one = adapter ? lab() : null!;
    afterAll(() => one?.free());
    const glow = (color: string) => matt("#000000", { emission: color });
    /** A wall that mirrors, seen head on: left of the middle it shows a green ball's side of what is behind the camera, right of it a red one's. */
    const mirrored = (roughness = 0, rays = true, x = 0) => new Scene3D().perspective({ position: [x, 0, 0], target: [x, 0, -2], fov: 60 }).tone({ mapping: null }).indirect(false).environment(null)
        .post([Post.ssr({ rays })]).draw(new Graphics3D()
            .box({ width: 6, height: 6, depth: 0.1, position: [0, 0, -2.05], material: Mat.lit({ fill: "#ffffff", metalness: 1, roughness }) })
            .box({ width: 2, height: 4, depth: 0.1, position: [-1, 0, 1], material: glow("#00ff00") })
            .box({ width: 2, height: 4, depth: 0.1, position: [1, 0, 1], material: glow("#ff0000") }));

    it("a mirror shows copies in the colours they were given", async () => {
        const px = await one.draw(new Scene3D().perspective({ position: [0, 0, 0], target: [0, 0, -2], fov: 60 }).tone({ mapping: null }).indirect(false).environment(grey(0.5)).post([Post.ssr({ rays: true })]).draw(new Graphics3D()
            .box({ width: 6, height: 6, depth: 0.1, position: [0, 0, -2.05], material: Mat.lit({ fill: "#ffffff", metalness: 1, roughness: 0 }) })
            .instances(Solid.box({ width: 2, height: 4, depth: 0.1 }), { instances: [{ position: [-1, 0, 1] }, { position: [1, 0, 1] }], colors: ["#00ff00", "#ff0000"], material: matt("#ffffff") } as never)));
        const [left, right] = [at(px, 0.35, 0.5), at(px, 0.65, 0.5)];
        expect(left[1]).toBeGreaterThan(left[0] * 5 + 0.1);
        expect(right[0]).toBeGreaterThan(right[1] * 5 + 0.1);
    });

    it("a mirror shows what is behind the camera", async () => {
        const px = await one.draw(mirrored());
        expect(one.issues()).toEqual([]);
        const [left, right] = [at(px, 0.35, 0.5), at(px, 0.65, 0.5)];
        expect(left[1]).toBeGreaterThan(0.9);
        expect(left[0]).toBeLessThan(0.01);
        expect(right[0]).toBeGreaterThan(0.9);
        expect(right[1]).toBeLessThan(0.01);
        const march = await one.draw(mirrored(0, false));
        expect(Math.max(...at(march, 0.35, 0.5))).toBeLessThan(0.01);
    });

    it("a rougher one softens it, evenly", async () => {
        const width = (px: Uint8Array) => { let n = 0; for (let u = 0.2; u < 0.8; u += 0.005) { const [r, g] = at(px, u, 0.5); if (r > 0.05 && g > 0.05) n++; } return n; };
        const sharp = await one.draw(mirrored(0)), soft = await one.draw(mirrored(0.3));
        expect(width(sharp)).toBeLessThanOrEqual(2);
        expect(width(soft)).toBeGreaterThan(8);
        let last = 0;
        for (let u = 0.3; u < 0.7; u += 0.01) {
            const r = at(soft, u, 0.5)[0];
            expect(r).toBeGreaterThan(last - 0.02);
            last = r;
        }
    });

    it("is one picture however it was reached, and a scene that marches sends no rays", async () => {
        const first = await one.draw(mirrored(0.2));
        await one.draw(mirrored(0.2, true, 0.4));
        expect(most(first, await one.draw(mirrored(0.2)))).toBe(0);
        await one.draw(mirrored(0.2, false));
        expect(one.passes().filter((p) => /aim|facing|reflected/.test(p))).toEqual([]);
    });

    const holes = { width: 4, height: 4, minFilter: "nearest", magFilter: "nearest", data: Uint8Array.from({ length: 64 }, (_, i) => ((i >> 2) + (i >> 4)) % 2 || i % 4 === 3 ? 255 : 0) } as const;
    const cube = Solid.box({ width: 0.9, height: 0.9, depth: 0.9 }), ball = Solid.sphere({ radius: 0.6 }), card = Solid.plane({ width: 1.2, height: 1.2 });
    const script = (body: string, more = {}) => Mat.shader(body, more as never);
    const SURFACE = "fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(0.8, 0.3, 0.1);";
    const things: Record<string, [Geometry3D, Material3D]> = {
        "a plain cube": [cube, matt("#c06030")],
        "one cut out by its own script": [cube, script(`${SURFACE} if (length(fract(in.local * 3.0) - 0.5) < 0.45) { discard; } return s; }`, { faces: "both" })],
        "a picture's holes": [card, matt("#c06030", { faces: "both", alphaTest: 0.5, maps: { opacity: holes } })],
        "one its own script moves": [ball, script(`fn vertex(in: VertexIn) -> Vertex { var v = new_vertex(in); v.position += in.normal * 0.15 * sin(in.position.y * 9.0); return v; }\n${SURFACE} return s; }`, { reach: 0.15 })],
        "one its heights move": [ball, matt("#c06030", { maps: { height: { noise: "fbm", scale: 2 } }, relief: { height: 0.3 } })],
        "worn edges": [cube.bevel(0.03), matt("#303440", { layers: [{ material: { fill: "#ffd890" }, mask: Mask.edges({ width: 0.08 }) }] })],
        "half of it seen through": [card, matt("#3060ff", { faces: "both", opacity: 0.5 })],
        "light that is added": [ball, Mat.lit({ fill: "#204060", lighting: { type: "unlit" }, blend: "additive" } as never)],
    };

    // A frame that compiled one for itself would wait for each in turn.
    it("are drawn with what was compiled ahead of them, whatever they show", { timeout: 180_000 }, async () => {
        const g = new Graphics3D().box({ width: 9, height: 9, depth: 0.1, position: [0, 0, -4], material: Mat.lit({ fill: "#ffffff", metalness: 1, roughness: 0.1 }) });
        Object.values(things).forEach(([body, material], i) => g.mesh(body, { position: [i % 4 - 1.5, (i >> 2) - 0.5, 0], material }));
        const scene = new Scene3D().perspective({ position: [0, 0, 6], target: [0, 0, 0], fov: 50 }).environment(Env.studio({})).light({ type: "sun", orbit: 40, elevation: 40, shadow: true }).shadows().indirect({ rays: true }).post([Post.ssr({ rays: true })]).draw(g);
        const other = lab(64);
        await other.ahead(scene);
        const made = other.stats().pipelines3d;
        await other.draw(scene);
        expect(other.stats().pipelines3d).toBe(made);
        expect(other.issues()).toEqual([]);
        other.free();
    });

    it("a lamp's glint on a ball is steady in a satin floor while the camera moves", async () => {
        const large = lab(256), light: number[] = [];
        for (let i = 0; i < 10; i++) {
            const g = new Graphics3D().box({ width: 6, height: 0.2, depth: 6, position: [0, -0.1, 0], material: Mat.lit({ fill: "#000000", roughness: 0.25 }) }).sphere({ radius: 0.45, position: [0, 0.45, -1], material: Mat.lit({ fill: "#ffffff", metalness: 1, roughness: 0.05 }) });
            const px = await large.draw(new Scene3D().perspective({ position: [i * 0.004, 1.6, 2.6], target: [i * 0.004, 0.2, -0.5], fov: 50 }).tone({ mapping: null }).indirect(false).environment(null).light({ type: "sun", orbit: 20, elevation: 38, intensity: 6 }).post([Post.ssr({ rays: true })]).draw(g));
            let sum = 0;
            for (let y = 128; y < 256; y++) for (let x = 0; x < 256; x++) sum += linear(px[(y * 256 + x) * 4 + 1]!);
            light.push(sum);
        }
        expect(large.issues()).toEqual([]);
        large.free();
        expect(Math.min(...light)).toBeGreaterThan(1);
        expect(Math.max(...light) / Math.min(...light)).toBeLessThan(1.05);
    });

    it("a bright ball leaves no streaks in the satin floor around it", async () => {
        const large = lab(256);
        // Only the ball has the panel behind the eye in it: the floor would show it in the ball, where a mirror in a mirror is dark.
        const scene = (ball: Material3D) => new Scene3D().perspective({ position: [0, 1.6, 2.6], target: [0, 0.2, -0.5], fov: 50 }).tone({ mapping: null }).indirect(false).environment(null).post([Post.ssr({ rays: true })]).draw(new Graphics3D()
            .box({ width: 6, height: 0.2, depth: 6, position: [0, -0.1, 0], material: Mat.lit({ fill: "#808080", roughness: 0.3 }) }).box({ width: 4, height: 0.1, depth: 4, position: [-5, 5, 4], material: matt("#000000", { emission: "#ffffff", emissionStrength: 300 }) })
            .sphere({ radius: 0.45, position: [0, 0.45, -1], material: ball }));
        const [where, dark, bright] = [glow("#ffffff"), matt("#000000"), Mat.lit({ fill: "#ffffff", metalness: 1, roughness: 0 })].map((m) => scene(m));
        const covers = (await large.draw(where!)).slice(), without = (await large.draw(dark!)).slice(), px = await large.draw(bright!);
        expect(large.issues()).toEqual([]);
        large.free();
        const ball = (x: number, y: number) => covers[(y * 256 + x) * 4 + 1]! > 128;
        let shows = 0, most = 0;
        for (let y = 4; y < 252; y++) for (let x = 4; x < 252; x++) {
            const i = (y * 256 + x) * 4 + 1;
            if (ball(x, y)) shows = Math.max(shows, px[i]!);
            else if (![-3, 0, 3].some((dx) => [-3, 0, 3].some((dy) => ball(x + dx, y + dy)))) most = Math.max(most, Math.abs(px[i]! - without[i]!));
        }
        expect(shows).toBe(255);
        expect(most).toBeLessThan(3);
    });

    it.each(Object.entries(things))("a mirror shows %s as it looks from behind the mirror", async (_, [body, material]) => {
        const large = lab(192);
        // The eye at 0, the mirror 2 in front of it, and the thing behind the eye; or the eye where the mirror shows it.
        const scene = (mirror: boolean) => {
            const g = new Graphics3D().mesh(body, { position: [0.1, 0.05, 1.5], rotation: [20, 35, 0], material }).box({ width: 0.5, height: 0.5, depth: 0.1, position: [0.2, 0.1, 3], material: glow("#30a040") });
            if (mirror) g.box({ width: 9, height: 9, depth: 0.1, position: [0, 0, -2.05], material: Mat.lit({ fill: "#ffffff", metalness: 1, roughness: 0 }) });
            return new Scene3D().perspective(mirror ? { position: [0, 0, 0], target: [0, 0, -2], fov: 25 } : { position: [0, 0, -4], target: [0, 0, 0], fov: 25 }).tone({ mapping: null }).indirect(false)
                .environment(Env.shader("fn sky(dir: vec3f) -> vec3f { return vec3f(0.3) + 0.2 * vec3f(dir.y); }", { background: true })).light({ type: "sun", orbit: 250, elevation: 30, intensity: 2 }).post([Post.ssr({ rays: true })]).draw(g);
        };
        const seen = (await large.draw(scene(false))).slice(), shown = await large.draw(scene(true));
        expect(large.issues()).toEqual([]);
        const empty = seen.slice(0, 4);
        let off = 0, of = 0;
        for (let y = 0; y < 192; y++) for (let x = 0; x < 192; x++) {
            const a = (y * 192 + x) * 4, b = (y * 192 + 191 - x) * 4;
            const apart = Math.max(...[0, 1, 2].map((c) => Math.abs(seen[a + c]! - shown[b + c]!)));
            if (Math.max(...[0, 1, 2].map((c) => Math.abs(seen[a + c]! - empty[c]!))) > 12) of++;
            if (apart > 10) off++;
        }
        // But for edges, which one ray a pixel has no steps for.
        expect(of).toBeGreaterThan(1500);
        expect(off / of).toBeLessThan(0.1);
        large.free();
    });
});

describe.skipIf(!adapter)("glass by rays", () => {
    const one = adapter ? lab() : null!;
    afterAll(() => one?.free());
    const glow = (color: string) => matt("#000000", { emission: color });
    const glass = (g: object = {}, more: object = {}) => Mat.lit({ fill: "#ffffff", roughness: 0, ...more, glass: { amount: 1, ...g } } as never);
    /** What is drawn in front of a wall that is green on the left and red on the right, by an eye at 0. */
    const before = (things: (g: Graphics3D) => Graphics3D, rays = true, wall = true) => {
        const g = new Graphics3D();
        if (wall) g.box({ width: 6, height: 12, depth: 0.1, position: [-3, 0, -5], material: glow("#00ff00") }).box({ width: 6, height: 12, depth: 0.1, position: [3, 0, -5], material: glow("#ff0000") });
        return new Scene3D().perspective({ position: [0, 0, 0], target: [0, 0, -2], fov: 40 }).tone({ mapping: null }).indirect(false).environment(null).post([Post.ssr({ rays })]).draw(things(g));
    };
    const marble = (g: Graphics3D) => g.sphere({ radius: 0.5, position: [0, 0, -2], material: glass({ thickness: 1 }) });
    const slab = (depth: number, own: object = {}, more: object = {}) => (g: Graphics3D) => g.box({ width: 4, height: 4, depth, position: [0, 0, -2], material: glass({ thickness: depth, ...own }, more) });

    it("a marble turns what is behind it round", async () => {
        const px = await one.draw(before(marble));
        expect(one.issues()).toEqual([]);
        const [left, right, beside] = [at(px, 0.4, 0.5), at(px, 0.6, 0.5), at(px, 0.05, 0.5)];
        expect(beside[1]).toBeGreaterThan(0.95);
        expect(left[0]).toBeGreaterThan(0.8);
        expect(left[1]).toBeLessThan(0.05);
        expect(right[1]).toBeGreaterThan(0.8);
        expect(right[0]).toBeLessThan(0.05);
    });

    it("shows what is beside the picture", async () => {
        const off = (g: Graphics3D) => marble(g).box({ width: 0.1, height: 6, depth: 6, position: [-3, 0, -3], material: glow("#0000ff") }).box({ width: 0.1, height: 6, depth: 6, position: [3, 0, -3], material: glow("#0000ff") });
        const blue = async (rays: boolean) => { const px = await one.draw(before(off, rays)); let n = 0; for (let i = 0; i < px.length; i += 4) if (px[i + 2]! > 150) n++; return n; };
        expect(await blue(false)).toBe(0);
        expect(await blue(true)).toBeGreaterThan(5);
    });

    it("its tint is as deep as the way light goes in it", async () => {
        const tinted = { tint: "#808080", tintDepth: 1 }, through = async (depth: number) => at(await one.draw(before(slab(depth, tinted))), 0.25, 0.5)[1];
        const [none, thin, thick] = [at(await one.draw(before(slab(0.5))), 0.25, 0.5)[1], await through(0.5), await through(1)];
        expect(thin / none).toBeCloseTo(Math.sqrt(linear(128)), 1.7);
        expect(thick / none).toBeCloseTo(linear(128), 1.7);
    });

    it("shows the page where nothing is behind it", async () => {
        const other = lab(64, "#0000ff");
        for (const own of [{}, { tint: "#808080" }]) {
            const [today, traced] = [(await other.draw(before(slab(0.5, own), false, false))).slice(), await other.draw(before(slab(0.5, own), true, false))];
            const middle = (32 * 64 + 16) * 4 + 2;
            expect(today[middle]).toBeGreaterThan(40);
            expect(Math.abs(today[middle]! - traced[middle]!)).toBeLessThan(4);
        }
        expect(other.issues()).toEqual([]);
        other.free();
    });

    it("fades evenly", async () => {
        const red = async (opacity: number) => at(await one.draw(before((g) => g.sphere({ radius: 0.5, position: [0, 0, -2], material: glass({ thickness: 1 }, { opacity }) }))), 0.4, 0.5)[0];
        const [gone, half, whole] = [await red(0.002), await red(0.5), await red(1)];
        expect(gone).toBeLessThan(0.03);
        expect(half).toBeCloseTo(whole / 2, 1.3);
    });

    it("is one picture however it was reached, and no pass where rays aren't asked for", async () => {
        const first = (await one.draw(before(marble))).slice();
        await one.draw(before(slab(0.5)));
        expect(most(first, await one.draw(before(marble)))).toBe(0);
        await one.draw(before(marble, false));
        expect(one.passes().filter((p) => /mark|bend|facing/.test(p))).toEqual([]);
    });

    it("is drawn with what was compiled ahead of it, and lit where its light ends", async () => {
        const g = marble(walls(new Graphics3D(), () => matt("#d0d0d0"), "front")).box({ width: 0.5, height: 0.5, depth: 0.5, position: [1, 0, -1], material: glass({ thickness: 0.5, tint: "#80ffc0" }, { roughness: 0.3 }) }).box({ width: 1, height: 1, depth: 0.1, position: [-1, -1, -1], material: Mat.lit({ fill: "#ffffff", metalness: 1, roughness: 0.1 }) });
        const scene = new Scene3D().perspective({ position: [0, 0, 3], target: [0, 0, 0], fov: 50 }).environment(Env.studio({})).light({ type: "sun", orbit: 40, elevation: 40, shadow: true }).shadows().indirect({ rays: true }).post([Post.ssr({ rays: true })]).draw(g);
        const other = lab(64);
        await other.ahead(scene);
        const made = other.stats().pipelines3d;
        await other.draw(scene);
        expect(other.stats().pipelines3d).toBe(made);
        expect(other.issues()).toEqual([]);
        other.free();
    });
});

import { describe, expect, it } from "vitest";
import { Geo, Graphics3D, Mat, Scene3D, Solid, type LightData3D, type Material3D, type Transform3D } from "@motionscript/core";
import { adapter, lab, most } from "./lab.js";

/** What the renderer leaves out because no view shows it, and that no picture tells. */

const N = 192;
type V3 = [number, number, number];
const matt = (fill: string, more: object = {}) => Mat.lit({ fill, roughness: 1, ...more });
const sun: LightData3D = { type: "sun", intensity: 0.7, orbit: 200, elevation: 30, shadow: true };
const seen = (g: Graphics3D, position: V3 = [0, 2, 6], target: V3 = [0, 0.5, 0]) => new Scene3D().perspective({ position, target, fov: 40 }).tone({ mapping: "none" }).ground(false)
    .light({ type: "sky", intensity: 0.4 }).light(sun).shadows().draw(g);
const pixel = (px: Uint8Array, x: number, y: number) => [...px.subarray((y * N + x) * 4, (y * N + x) * 4 + 4)] as number[];
const middle = (px: Uint8Array) => pixel(px, N / 2, N / 2);
const floor = Solid.box({ width: 60, height: 0.2, depth: 60 });
const post = Solid.box({ width: 0.3, height: 1.4, depth: 0.3 });
/** Posts all round the eye, most of them out of the picture. */
const field: Transform3D[] = Array.from({ length: 900 }, (_, i) => ({ position: [(i % 30) * 2 - 29, 0.7, Math.floor(i / 30) * 2 - 29], rotation: [0, i * 17, 0] }));
const colors = field.map((_, i) => ["#d04030", "#30a050", "#4060d0", "#d0c040"][i % 4]!);

const COLOUR = "fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); let k = in.instance % 5u; s.color = s.color * vec3f(0.3 + 0.17 * f32(k)); return s; }";
const still = (reach?: number) => Mat.shader(`fn vertex(in: VertexIn) -> Vertex { return new_vertex(in); }\n${COLOUR}`, reach === undefined ? {} : { reach });

describe.skipIf(!adapter)("the depth that comes before the light", { timeout: 120_000 }, () => {
    /** Whether the last frame laid its depth down first. A Mac's GPU draws in tiles, and has no use for it. */
    const first = (one: ReturnType<typeof lab>) => one.passes().includes("r3d-depth-first");
    const USED = process.platform !== "darwin";
    const cube = Solid.box({ width: 1.6, height: 1.6, depth: 0.2 });
    // Nothing that is seen, in the floor: but what blends and leaves a depth keeps the depth of all after it from coming first.
    const last = (g: Graphics3D) => g.mesh(Solid.box({ width: 0.05, height: 0.05, depth: 0.05 }), { material: Mat.lit({ lighting: { type: "unlit" }, fill: "#000000", blend: "additive", depthWrite: true }), position: [0, -0.1, 0], renderOrder: -1, shadow: false });
    const back: V3 = [0, 0.8, -1], front: V3 = [0, 0.8, 1];
    /** Sheets close behind each other, so that much of what is drawn is hidden. */
    const sheets = (g: Graphics3D) => g.instances(Solid.box({ width: 5, height: 3, depth: 0.02 }), { instances: Array.from({ length: 40 }, (_, i) => ({ position: [0, 1, -1.5 - i * 0.05] })), material: matt("#707070") });
    // The near one first, then the one behind it, which is drawn over by nothing.
    const stage = (near: Material3D, more: Material3D = matt("#2050ff"), before = (g: Graphics3D) => g) => seen(sheets(before(new Graphics3D())).mesh(floor, { material: matt("#8a8a8a"), position: [0, -0.1, 0] })
        .mesh(cube, { material: near, position: front }).mesh(cube, { material: more, position: back }).instances(post, { instances: field.slice(300, 500), material: matt("#a0a0a0"), colors: colors.slice(300, 500) }));
    const holes = "s.color = vec3f(1.0, 0.0, 0.0); if (fract(in.local.x * 4.0) < 0.5) { discard; }";
    const cases: Record<string, Material3D> = {
        plain: matt("#ff0000"),
        "cut out": matt("#ff0000", { alphaTest: 0.5, maps: { opacity: { width: 2, height: 1, minFilter: "nearest", magFilter: "nearest", data: Uint8Array.from([0, 0, 0, 255, 255, 255, 255, 255]) } } }),
        "a shader that discards": Mat.shader(`fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); ${holes} return s; }`),
        "a shader that moves": Mat.shader("fn vertex(in: VertexIn) -> Vertex { var v = new_vertex(in); v.position.x += 0.3 * sin(in.position.y * 9.0); return v; }\nfn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(1.0, 0.0, 0.0); return s; }", { reach: 0.3 }),
        "both faces": matt("#ff0000", { faces: "both" }),
        "see-through": matt("#ff0000", { opacity: 0.5 }),
        "adding its light": matt("#400000", { blend: "additive", depthWrite: true }),
        "over all": matt("#ff0000", { depthTest: false }),
        "no depth of its own": matt("#ff0000", { depthWrite: false }),
        "drawn in lines": matt("#ff0000", { wireframe: true }),
        "nudged": matt("#ff0000", { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    };

    // The first of these: a pipeline made is kept for every renderer on the GPU.
    it("compiles nothing in a frame that was prepared", async () => {
        for (const [name, material] of Object.entries(cases)) {
            const one = lab(N);
            // What a frame does is known from one before; what this one draws is new to it.
            await one.draw(seen(new Graphics3D().mesh(floor, { material: Mat.normal() })));
            await one.ahead(stage(material));
            const made = one.stats().pipelines3d;
            await one.draw(stage(material));
            expect(first(one), name).toBe(USED);
            expect(one.stats().pipelines3d, name).toBe(made);
            one.free();
        }
    });

    it("leaves every picture as it is without", async () => {
        for (const [name, material] of Object.entries(cases)) for (const swapped of [false, true]) {
            const one = lab(N), scene = (before?: typeof last) => (swapped ? stage(matt("#2050ff"), material, before) : stage(material, undefined, before));
            const without = Uint8Array.from(await one.draw(scene(last)));
            expect(first(one), name).toBe(false);
            await one.ahead(scene());
            const px = await one.draw(scene());
            expect(first(one), name).toBe(USED);
            expect(most(px, without), `${name}${swapped ? ", behind" : ""}`).toBe(0);
            expect(one.issues(), name).toEqual([]);
            one.free();
        }
    });

    it("shows what is behind a cut-out's holes", async () => {
        for (const name of ["cut out", "a shader that discards"]) {
            const one = lab(N);
            await one.ahead(stage(cases[name]!));
            const px = await one.draw(stage(cases[name]!));
            const row = Array.from({ length: N }, (_, x) => pixel(px, x, N / 2 - 8));
            expect(row.filter(([r, , b]) => b! > 2 * r!).length, `${name}: behind`).toBeGreaterThan(8);
            expect(row.filter(([r, , b]) => r! > 2 * b!).length, `${name}: in front`).toBeGreaterThan(8);
            one.free();
        }
    });

    it("comes first only where that hides more than it costs", async () => {
        const one = lab(N);
        const drawn = async (g: Graphics3D) => {
            await one.ahead(seen(g));
            await one.draw(seen(g));
            return first(one);
        };
        const balls = Array.from({ length: 400 }, (_, i) => ({ position: [(i % 20) * 0.2 - 1.9, Math.floor(i / 20) * 0.2 - 1.5, 0] as V3 }));
        expect(await drawn(new Graphics3D().instances(Solid.sphere({ radius: 0.1, segments: 48 }), { instances: balls, material: matt("#a0a0a0") }))).toBe(false);
        expect(await drawn(sheets(new Graphics3D()))).toBe(USED);
        one.free();
    });

    it("holds for grass and a mirrored mesh too", async () => {
        const one = lab(N);
        const scene = (before = (g: Graphics3D) => g) => seen(sheets(before(new Graphics3D())).mesh(floor, { material: matt("#8a6a4a"), position: [0, -0.1, 0] }).mesh(cube, { material: matt("#ff0000"), position: front, scale: [-1, 1, 1] })
            .scatter({ on: Solid.box({ width: 6, height: 0.1, depth: 6 }), density: 30, things: { geometry: Geo.grass({ height: 0.4 }), fill: "#5f8a3e" } }));
        const without = Uint8Array.from(await one.draw(scene(last)));
        expect(first(one)).toBe(false);
        await one.ahead(scene());
        expect(most(await one.draw(scene()), without)).toBe(0);
        expect(first(one)).toBe(USED);
        one.free();
    });
});

describe.skipIf(!adapter)("copies out of a view", { timeout: 120_000 }, () => {
    it("are missed by no picture, shadow or mirror, and leave the others their colours and places", async () => {
        const one = lab(N);
        const mirror = Mat.lit({ fill: "#202020", roughness: 0.05, mirror: { amount: 1 } } as never);
        // How far a shader moves a vertex isn't known unless it says, so without `reach` all of them are drawn.
        for (const [name, ground, more] of [["plain", matt("#8a8a8a"), (s: Scene3D) => s], ["mirrored", mirror, (s: Scene3D) => s], ["indirect", matt("#8a8a8a"), (s: Scene3D) => s.indirect({ reach: 1 })]] as const)
            for (const position of [[0, 2, 6], [14, 1, -3]] as V3[]) {
                const scene = (reach?: number) => more(seen(new Graphics3D().mesh(floor, { material: ground, position: [0, -0.1, 0] }).instances(post, { instances: field, material: still(reach), colors }), position));
                const all = Uint8Array.from(await one.draw(scene())), few = await one.draw(scene(1e-6));
                expect(most(few, all), `${name} from ${position}`).toBe(0);
                expect(new Set(all).size, name).toBeGreaterThan(20);
            }
        expect(one.issues()).toEqual([]);
        one.free();
    });

    it("still cast their shadows into it", async () => {
        const one = lab(N);
        // The sun is behind the eye, and so is what stands in its way.
        const low: LightData3D = { type: "sun", intensity: 0.7, orbit: 90, elevation: 25, shadow: true };
        const wall = Solid.box({ width: 1.5, height: 5, depth: 0.3 });
        const picture = async (at: V3[], shadow = true) => Uint8Array.from(await one.draw(new Scene3D().perspective({ position: [0, 3, 4], target: [0, 0, 0], fov: 40 }).tone({ mapping: "none" }).ground(false)
            .light({ type: "sky", intensity: 0.4 }).light(low).shadows()
            .draw(new Graphics3D().mesh(floor, { material: matt("#ffffff"), position: [0, -0.1, 0] }).instances(wall, { instances: at.map((position) => ({ position })), material: matt("#ff0000"), shadow }))));
        const behind: V3 = [0, 2.5, 7], ahead: V3 = [0, 2.5, -40];
        const lit = await picture([behind, ahead], false), shaded = await picture([ahead, behind]);
        expect(middle(shaded)[0]).toBeLessThan(middle(lit)[0]! * 0.85);
        expect(most(shaded, await picture([behind, ahead]))).toBe(0);
        one.free();
    });

    it("that a shader moves into it are drawn", async () => {
        const one = lab(N);
        const moved = (reach?: number) => Mat.shader("fn vertex(in: VertexIn) -> Vertex { var v = new_vertex(in); v.position.x += 12.0; return v; }\nfn shade(in: SurfaceIn) -> vec4f { return vec4f(1.0, 0.0, 0.0, 1.0); }", reach === undefined ? {} : { reach });
        for (const reach of [undefined, 12]) {
            const px = await one.draw(seen(new Graphics3D().instances(Solid.box({ width: 1, height: 1, depth: 1 }), { instances: [{ position: [-12, 0.5, 0] }, { position: [-80, 0.5, 0] }], material: moved(reach) })));
            expect(middle(px), `reach ${reach}`).toEqual([255, 0, 0, 255]);
        }
        one.free();
    });

    it("don't change which one is found at a point", async () => {
        const one = lab(N);
        const scene = new Scene3D().orthographic({ position: [0, 0, 6], target: [0, 0, 0], frustumHeight: 3 }).tone({ mapping: "none" }).light({ type: "ambient", intensity: 1 });
        const add = (id: string, at: V3[]) => { scene.begin({ id } as never); scene.draw(new Graphics3D().instances(Solid.box({ width: 0.5, height: 0.5, depth: 0.5 }), { instances: at.map((position) => ({ position })), material: matt("#808080") })); scene.end(); };
        add("left", [[-50, 0, 0], [-1, 0, 0], [50, 0, 0]]);
        add("right", [[80, 0, 0], [90, 0, 0], [1, 0, 0]]);
        await one.draw(scene);
        expect((await one.at(0.5 - 1 / 3, 0.5))?.nodeId).toBe("left");
        expect((await one.at(0.5 + 1 / 3, 0.5))?.nodeId).toBe("right");
        expect(await one.at(0.5, 0.5)).toBeNull();
        one.free();
    });
});

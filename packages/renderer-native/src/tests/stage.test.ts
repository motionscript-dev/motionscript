import { describe, expect, it } from "vitest";
import { Env, fieldOfView3D, Graphics3D, kelvin3D, Mat, Post, Scene3D, subframeSamples, type CameraData3D, type LightData3D, type PerspectiveCameraData3D, type Subframe, type ToneType3D } from "@motionscript/core";
import { Box3D, Canvas3D, collectBoxes, Sphere3D, type NodeBox } from "@motionscript/core/sdk";
import { adapter, lab, linear, most } from "./lab.js";

/** The lights' one scale, and the camera's lens, against what they promise. */

const white = Mat.lit({ fill: "#ffffff", roughness: 1 });
type Lab = ReturnType<typeof lab>;

describe.skipIf(!adapter)("a light", { timeout: 60_000 }, () => {
    /** What a white card at the origin that faces the light sends back, linear. */
    const card = async (one: Lab, light: LightData3D, scale = 1): Promise<[number, number, number]> => {
        const size = 0.02 * scale;
        const scene = new Scene3D()
            .orthographic({ position: [0, 0, 50 * scale], target: [0, 0, 0], frustumHeight: size })
            .tone({ mapping: null });
        scene.begin({ id: "scaled", transform: { scale } });
        scene.light(light).draw(new Graphics3D().plane({ width: 1, height: 1, material: white }));
        scene.end();
        const px = await one.draw(scene), at = (48 * 96 + 48) * 4;
        return [linear(px[at]!), linear(px[at + 1]!), linear(px[at + 2]!)];
    };
    /** Each kind where its strength is measured: in front of the card, which faces +z. */
    const KINDS: Record<string, (intensity: number, more?: object) => LightData3D> = {
        ambient: (intensity, more) => ({ type: "ambient", intensity, ...more }),
        sun: (intensity, more) => ({ type: "sun", orbit: 90, elevation: 0, intensity, ...more }),
        sky: (intensity) => ({ type: "sky", sky: "#ffffff", ground: "#ffffff", intensity }),
        lamp: (intensity, more) => ({ type: "lamp", position: [0, 0, 1], intensity, ...more }),
        spot: (intensity, more) => ({ type: "spot", position: [0, 0, 7], target: [0, 0, 0], intensity, ...more }),
        softBox: (intensity, more) => ({ type: "softBox", position: [0, 0, 3], target: [0, 0, 0], intensity, ...more }),
    };

    it("of any kind lights a white card to its strength, in a scene of any scale", async () => {
        const one = lab();
        for (const [kind, of] of Object.entries(KINDS)) for (const strength of [0.1, 0.5, 0.9]) for (const scale of [1, 0.01, 100]) {
            for (const v of await card(one, of(strength), scale)) expect(v / strength, `${kind} ${strength} x ${scale}`).toBeCloseTo(1, 1.5);
        }
        one.free();
    });

    it("at a target is as strong however far off and however large", async () => {
        const one = lab();
        for (const away of [1, 4, 40]) {
            expect((await card(one, KINDS.spot!(0.5, { position: [0, 0, away] })))[0], `spot ${away}`).toBeCloseTo(0.5, 1.7);
            for (const width of [0.2, 2, 4]) expect((await card(one, KINDS.softBox!(0.5, { position: [0, 0, away], width, height: width / 2 })))[0], `soft box ${width} at ${away}`).toBeCloseTo(0.5, 1.7);
        }
        // From there it falls off with the square of the distance.
        expect((await card(one, KINDS.lamp!(0.9, { position: [0, 0, 2] })))[0]).toBeCloseTo(0.225, 1.9);
        expect((await card(one, KINDS.lamp!(0.9, { position: [0, 0, 3] })))[0]).toBeCloseTo(0.1, 1.9);
        one.free();
    });

    it("of another colour temperature is as bright", async () => {
        const one = lab();
        for (const kelvin of [2700, 5600, 9000]) {
            const seen = await card(one, KINDS.sun!(0.3, { temperature: kelvin }));
            seen.forEach((v, i) => expect(v / (0.3 * kelvin3D(kelvin)[i]!), `${kelvin}`).toBeCloseTo(1, 1.3));
        }
        one.free();
    });
});

describe.skipIf(!adapter)("a camera's lens", { timeout: 180_000 }, () => {
    const N = 480;
    /** A card half black and half white, `far` metres away, which fills the picture. */
    const edge = (camera: Partial<PerspectiveCameraData3D>, far: number) => new Scene3D()
        .perspective({ position: [0, 0, 0], target: [0, 0, -1], ...camera })
        .draw(new Graphics3D()
            .plane({ width: far * 4, height: far * 4, position: [-far * 2, 0, -far], material: Mat.lit({ fill: "#000000", lighting: { type: "unlit" } }) })
            .plane({ width: far * 4, height: far * 4, position: [far * 2, 0, -far], material: Mat.lit({ fill: "#ffffff", lighting: { type: "unlit" } }) }));

    /** How wide the edge in the middle of a picture is blurred, in pixels: the disk whose blur has its variance. */
    const wide = (light: (i: number) => number) => {
        const row = Array.from({ length: N }, (_, x) => light(N * (N / 2) + x));
        let sum = 0, first = 0, second = 0;
        for (let x = 1; x < N; x++) {
            const step = row[x]! - row[x - 1]!;
            sum += step; first += step * x; second += step * x * x;
        }
        return 4 * Math.sqrt(Math.max(second / sum - (first / sum) ** 2 - 1 / 12, 0));
    };
    const preview = async (one: Lab, scene: Scene3D) => {
        const px = await one.draw(scene);
        return wide((i) => linear(px[i * 4]!));
    };
    const exported = async (one: Lab, scene: () => Scene3D) => {
        const sum = new Float32Array(N * N), samples = subframeSamples(64) as Subframe[];
        for (const s of samples) {
            const px = await one.draw(scene(), {}, undefined, s);
            for (let i = 0; i < sum.length; i++) sum[i] += linear(px[i * 4]!) / samples.length;
        }
        return wide((i) => sum[i]!);
    };
    /** The thin lens: a point `far` away, in millimetres on the sensor, with `focus` sharp. */
    const circle = (lens: number, fStop: number, focus: number, far: number) => (lens / fStop) * (Math.abs(far - focus) / far) * (lens / (focus * 1000 - lens));

    it("blurs what is out of focus as a real one does, in a preview and in a sampled export", async () => {
        const one = lab(N);
        for (const [lens, fStop, focus, far] of [[50, 2.8, 1.5, 3], [50, 1.4, 1.5, 3], [50, 2.8, 1.5, 0.9], [85, 2, 3, 8]] as const) {
            const scene = () => edge({ lens, fStop, focus }, far);
            // A square picture is on 24 mm of the sensor's height.
            const real = (circle(lens, fStop, focus, far) / 24) * N;
            const name = `${lens} mm f/${fStop} at ${focus} m, ${far} m away: ${real} px`;
            expect((await preview(one, scene())) / real, `preview, ${name}`).toBeCloseTo(1, 1);
            expect((await exported(one, scene)) / real, `export, ${name}`).toBeCloseTo(1, 1);
        }
        one.free();
    });

    it("goes by what is seen, also where that leaves no depth", async () => {
        const one = lab(N);
        const things: Record<string, (g: Graphics3D, z: number) => Graphics3D> = {
            glass: (g, z) => g.sphere({ radius: 0.35, position: [0, 0, z], material: Mat.lit({ fill: "#ffffff", roughness: 0.05, glass: { thickness: 0.4, tint: "#804020" } }) }),
            "a see-through ball": (g, z) => g.sphere({ radius: 0.35, position: [0, 0, z], material: Mat.lit({ fill: "#c02020", opacity: 0.7 }) }),
            "a sprite": (g, z) => g.sprite({ position: [0, 0, z], scale: 0.6, material: { type: "sprite", color: "#c02020", opacity: 0.9 } }),
            "a line": (g, z) => g.line({ points: [[-0.35, -0.3, z], [0.15, 0.3, z]], material: { type: "lineBasic", color: "#c02020" } }),
        };
        /** The largest step from one pixel to the next along the row through its left side. */
        const edgeOf = (px: Uint8Array) => {
            let most = 0;
            for (let x = 1; x < N * 0.45; x++) most = Math.max(most, Math.abs(px[(N * (N / 2) + x) * 4 + 1]! - px[(N * (N / 2) + x - 1) * 4 + 1]!));
            return most;
        };
        const drawn = async (of: (g: Graphics3D, z: number) => Graphics3D, z: number, focus: number, fStop?: number) => one.draw(new Scene3D()
            .perspective({ position: [0, 0, 0], target: [0, 0, -1], lens: 50, focus, ...(fStop && { fStop }) }).environment(Env.studio())
            .draw(of(new Graphics3D().plane({ width: 90, height: 90, position: [0, 0, -30], material: Mat.lit({ fill: "#e8e8e8", lighting: { type: "unlit" } }) }), z)));
        for (const [name, of] of Object.entries(things)) {
            const sharp = edgeOf(await drawn(of, -2, 2));
            expect(sharp, name).toBeGreaterThan(20);
            expect(edgeOf(await drawn(of, -2, 2, 1.4)) / sharp, `${name} in focus`).toBeGreaterThan(0.6);
            if (name !== "glass") expect(edgeOf(await drawn(of, -2, 30, 1.4)) / sharp, `${name} out of it`).toBeLessThan(0.5);
        }
        // A pane before what is in focus doesn't blur it.
        const pane = (g: Graphics3D, z: number) => things["a sprite"]!(g, z).box({ width: 2, height: 2, depth: 0.02, position: [0, 0, -0.8], material: Mat.lit({ roughness: 0, glass: { thickness: 0.02 } }) });
        expect(edgeOf(await drawn(pane, -2, 2, 1.4)) / edgeOf(await drawn(pane, -2, 2))).toBeGreaterThan(0.8);
        one.free();
    });

    it("draws nothing more for one with no stop", async () => {
        const one = lab(N);
        const glass = new Graphics3D().sphere({ radius: 0.5, position: [0, 0, -3], material: Mat.lit({ glass: {} }) });
        const passes = async (camera: object) => {
            await one.draw(new Scene3D().perspective({ position: [0, 0, 0], target: [0, 0, -1], ...camera }).environment(Env.studio()).draw(glass));
            return one.passes();
        };
        const [plain, open] = [await passes({}), await passes({ fStop: 2, focus: 3 })];
        for (const pass of ["r3d-through", "r3d-depth", "fs_dof", "fs_dof_fill"]) {
            expect(plain).not.toContain(pass);
            if (open.length > 0) expect(open).toContain(pass);
        }
        one.free();
    });

    it("leaves all of it sharp in focus, and with no stop", async () => {
        const one = lab(N);
        expect(await preview(one, edge({ lens: 50, fStop: 1.4, focus: 3 }, 3))).toBeLessThan(1);
        expect(await preview(one, edge({ lens: 50 }, 3))).toBeLessThan(1);
        one.free();
    });

    it("is one, said as a focal length or as a field of view", async () => {
        const one = lab(N);
        const things = new Graphics3D().box({ position: [0.5, 0.2, -4], fill: "#c04030" }).sphere({ radius: 0.6, position: [-0.7, -0.1, -7], fill: "#3060c0" });
        const seen = (camera: Partial<PerspectiveCameraData3D>) => one.draw(new Scene3D().perspective({ position: [0, 0, 0], target: [0, 0, -1], fStop: 2, focus: 4, ...camera }).environment(Env.studio()).draw(things));
        for (const lens of [24, 50, 135]) expect(most(await seen({ lens }), await seen({ fov: fieldOfView3D({ lens }, 1) })), `${lens}`).toBeLessThanOrEqual(1);
        one.free();
    });
});

describe.skipIf(!adapter)("a scene with nothing said of its size", { timeout: 60_000 }, () => {
    it("looks the same a tenth as large, a hundred times, or in miniature", async () => {
        const one = lab(240);
        const scene = (k: number, camera: Partial<CameraData3D> = {}) => new Scene3D()
            .camera({ type: "perspective", orbit: 30, elevation: 20, distance: 6 * k, target: [0, 0.6 * k, 0], ...camera } as CameraData3D)
            .environment(Env.studio()).shadows().ground(true).indirect(true).fog({ type: "distance", color: "#ffffff" })
            .draw(new Graphics3D()
                .sphere({ radius: 0.6 * k, position: [0, 0.6 * k, 0], fill: "#c04030" })
                .box({ width: k, height: 0.4 * k, depth: k, position: [1.1 * k, 0.2 * k, 0], fill: "#ffffff" })
                .box({ width: 0.3 * k, height: 1.5 * k, depth: 0.3 * k, position: [-1 * k, 0.75 * k, 0], fill: "#808080" }));
        const at1 = await one.draw(scene(1));
        for (const k of [0.01, 0.1, 100]) {
            const other = await one.draw(scene(k));
            const apart = at1.reduce((sum, v, i) => sum + Math.abs(v - other[i]!), 0) / at1.length;
            expect(apart, `x ${k}`).toBeLessThan(0.05);
        }
        expect(one.issues()).toEqual([]);
        one.free();
    });
});

describe.skipIf(!adapter)("a colour", { timeout: 60_000 }, () => {
    /** OKLab times 100, where 2 apart is just seen. */
    const lab100 = (rgb: readonly number[]) => {
        const [r, g, b] = rgb.map(linear) as [number, number, number];
        const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
        return [21.04542553 * l + 79.3617785 * m - 0.40720468 * s, 197.79984951 * l - 242.8592205 * m + 45.05937099 * s, 2.59040371 * l + 78.27717662 * m - 80.8675766 * s];
    };
    const COLOURS = ["#c8324a", "#e4002b", "#ff3b30", "#ff6a00", "#ffc400", "#f5e663", "#1e9e4a", "#00a77e", "#7d8a5c", "#1d5fd1", "#0a66ff", "#3b6fd6", "#21409a", "#7b2ff7", "#e8617c", "#ff4fa3", "#f1c9a9", "#d9a582", "#8d5524", "#4a2c1a", "#f7f7f5", "#b8b8b8", "#6e6e6e", "#141414"];

    it("lit to 1 is the one that was written, and white has room over it", async () => {
        const one = lab();
        const at = (48 * 96 + 48) * 4;
        const shown = async (fill: string, intensity = 1) => (await one.draw(new Scene3D()
            .orthographic({ position: [0, 0, 10], target: [0, 0, 0], frustumHeight: 1 })
            .light({ type: "sun", orbit: 90, elevation: 0, intensity })
            .draw(new Graphics3D().plane({ width: 4, height: 4, material: Mat.lit({ fill, roughness: 1 }) })))).slice(at, at + 3);
        const off: number[] = [];
        for (const fill of COLOURS) {
            const [a, b] = [lab100([...await shown(fill)]), lab100([1, 3, 5].map((i) => parseInt(fill.slice(i, i + 2), 16)))];
            off.push(Math.hypot(...a.map((v, i) => v - b[i]!)));
            expect(off.at(-1), fill).toBeLessThan(4);
        }
        expect(off.reduce((sum, v) => sum + v) / off.length).toBeLessThan(2);
        const paper = (await shown("#ffffff"))[0]!, bright = (await shown("#ffffff", 3))[0]!;
        expect(paper).toBeGreaterThan(238);
        expect(paper).toBeLessThan(bright - 5);
        one.free();
    });

    it("keeps its hue and its strength in little light", async () => {
        const one = lab();
        const at = (48 * 96 + 48) * 4;
        const shown = async (fill: string, intensity: number, mapping?: ToneType3D) => {
            const scene = new Scene3D().orthographic({ position: [0, 0, 10], target: [0, 0, 0], frustumHeight: 1 }).light({ type: "ambient", intensity })
                .draw(new Graphics3D().plane({ width: 4, height: 4, material: Mat.lit({ fill, roughness: 1 }) }));
            return [...(await one.draw(mapping ? scene.tone({ mapping: { type: mapping } }) : scene)).slice(at, at + 3)];
        };
        for (const fill of [...COLOURS, "#333333", "#56633f", "#7a4a33", "#808080"]) for (const intensity of [0.25, 0.1, 0.04]) {
            const [seen, plain] = [await shown(fill, intensity), await shown(fill, intensity, "linear")];
            const [a, b] = [lab100(seen), lab100(plain)];
            expect(Math.hypot(...a.map((v, i) => v - b[i]!)), `${fill} at ${intensity}: ${seen} for ${plain}`).toBeLessThan(1);
        }
        expect((await shown("#333333", 0.25))[0]).toBeGreaterThan(15);
        one.free();
    });
});

describe.skipIf(!adapter)("a stage", { timeout: 60_000 }, () => {
    const N = 240;

    it("has its ground under the things on it, whatever sky is painted around them", async () => {
        const one = lab();
        const shown = async (sky: object, ground = true) => {
            const g = new Graphics3D().box({ width: 1, height: 1, depth: 1, position: [0, 0.5, 0], material: white });
            g.sphere({ radius: 60, material: Mat.lit({ fill: "#ffffff", lighting: { type: "unlit" }, faces: "back" }), ...sky });
            return Uint8Array.from(await one.draw(new Scene3D().perspective({ position: [3, 4, 4], target: [0.3, 0, 0], fov: 30 }).tone({ mapping: null })
                .environment(Env.studio()).shadows().ground(ground).draw(g)));
        };
        for (const sky of [{}, { shadow: false }]) {
            const on = await shown(sky), off = await shown(sky, false);
            let shaded = 0;
            for (let i = 0; i < on.length; i += 4) if (off[i]! - on[i]! > 20) shaded++;
            expect(shaded, JSON.stringify(sky)).toBeGreaterThan(200);
        }
        one.free();
    });

    it("draws no line around the ground, which is not seen", async () => {
        const one = lab(200);
        const px = await one.draw(new Scene3D().perspective({ position: [0, 3, 8], target: [0, 0.5, 0], fov: 60 }).environment(Env.studio()).shadows().ground(true)
            .post([Post.outline({ color: "#ff0000", thickness: 3 })]).draw(new Graphics3D().box({ width: 1, height: 1, depth: 1, position: [0, 0.5, 0], fill: "#ffffff" })));
        let around = 0, elsewhere = 0;
        for (let i = 0; i < px.length; i += 4) {
            if (px[i]! < 150 || px[i + 1]! > 60 || px[i + 3]! < 100) continue;
            const x = (i / 4) % 200, y = Math.floor(i / 4 / 200);
            if (x > 70 && x < 130 && y > 70 && y < 130) around++; else elsewhere++;
        }
        expect([around > 60, elsewhere]).toEqual([true, 0]);
        one.free();
    });

    it("gets lighter in even steps as a light comes in beside its studio", async () => {
        const one = lab(N);
        const at = async (light: object) => {
            const stage = Canvas3D({ width: N, height: N, distance: 5, target: [0, 0.6, 0], lights: [light], children: [Sphere3D({ radius: 0.6, y: 0.6, fill: "#c0a080" })] } as never);
            (stage as unknown as { layout(box: object, scope: object): void }).layout({ x: 0, y: 0, width: N, height: N }, {});
            return one.draw((stage as unknown as { _scene3D(): Scene3D })._scene3D());
        };
        // Each from the camera's side, where what is seen is what it lights.
        for (const light of [
            { type: "ambient" }, { type: "sky" }, { type: "sun", orbit: 60, elevation: 40 }, { type: "spot", position: [2, 3, 4], target: [0, 0.6, 0] },
            { type: "softBox", position: [2, 3, 4], target: [0, 0.6, 0] }, { type: "lamp", position: [0.4, 1, 1.6] },
        ]) {
            const steps: Uint8Array[] = [];
            for (let i = 0; i <= 10; i++) steps.push(Uint8Array.from(await at({ ...light, intensity: i / 10 })));
            const lit = steps.map((px) => {
                let sum = 0, n = 0;
                for (let i = 0; i < px.length; i += 4) if (px[i + 3] === 255) { sum += px[i]!; n++; }
                return sum / n;
            });
            for (let i = 1; i < steps.length; i++) {
                expect(lit[i]! - lit[i - 1]!, `${light.type} at ${i / 10}: ${lit}`).toBeGreaterThan(-0.5);
                // Alpha, too: the ground's shadow doesn't come or go at once.
                expect(most(steps[i]!, steps[i - 1]!), `${light.type} at ${i / 10}`).toBeLessThan(60);
            }
        }
        one.free();
    });

    it("shows a ground's whole shadow, as a floor would", async () => {
        const one = lab(200);
        const shown = async (floor: boolean, sun: object, things: Graphics3D) => {
            const scene = new Scene3D().perspective({ position: [4, 6, 8], target: [0, 0, 0], fov: 40 }).tone({ mapping: null }).environment(null)
                .light({ type: "ambient", intensity: 0.4 }).light({ type: "sun", intensity: 0.6, ...sun }).shadows().ground(!floor).draw(things)
                .draw(new Graphics3D().sphere({ radius: 60, material: Mat.lit({ fill: "#ffffff", lighting: { type: "unlit" }, faces: "back" }) }));
            if (floor) scene.draw(new Graphics3D().plane({ width: 60, height: 60, rotation: [-90, 0, 0], position: [0, -2e-3, 0], material: white }));
            const px = await one.draw(scene);
            let dark = 0;
            for (let i = 0; i < px.length; i += 4) if (px[i]! < (floor ? 225 : 245) && px[i]! === px[i + 1]) dark++;
            return dark;
        };
        const slab = new Graphics3D().box({ width: 4, height: 0.4, depth: 4, position: [0, 0.2, 0], fill: "#ff0000" });
        const ball = new Graphics3D().sphere({ radius: 0.7, position: [0, 1.6, 0], fill: "#ff0000" });
        for (const [name, sun, things] of [["a slab", { elevation: 55, orbit: 150 }, slab], ["a ball under a high sun", { elevation: 88, orbit: 90 }, ball]] as const) {
            const [ground, floor] = [await shown(false, sun, things), await shown(true, sun, things)];
            expect(floor, name).toBeGreaterThan(100);
            expect(ground / floor, `${name}: ${ground} for ${floor}`).toBeGreaterThan(0.85);
        }
        one.free();
    });

    it("is drawn where its nodes are picked, through any lens and in any unit", async () => {
        const one = lab(N);
        const [aside, ahead] = [{ x: 0.8, y: 0.3, z: -0.4 }, { x: -0.6, y: 0.2, z: 0.9 }];
        for (const [name, k, props] of [
            ["as it starts", 1, {}],
            ["through a long lens", 1, { lens: 135, distance: 24, target: [0.1, 0.2, 0] }],
            ["on another sensor", 1, { lens: 24, sensor: 24, distance: 6 }],
            ["by its field of view", 1, { fov: 60, distance: 4 }],
            ["with an open aperture", 1, { fStop: 16, focus: "aside" }],
            ["orthographic", 1, { projection: "orthographic", frustumHeight: 4 }],
            ["in miniature", 0.01, { distance: 0.08 }],
            ["a hundred times as large", 100, { distance: 800 }],
        ] as const) {
            const box = (id: string, at: typeof aside, fill: string) => Box3D({ id, width: 0.6 * k, height: 0.4 * k, depth: 0.5 * k, x: at.x * k, y: at.y * k, z: at.z * k, material: { lighting: { type: "unlit" } }, fill });
            const stage = Canvas3D({ width: N, height: N, ...props, children: [box("aside", aside, "#ff0000"), box("ahead", ahead, "#00ff00")] } as never);
            (stage as unknown as { layout(box: object, scope: object): void }).layout({ x: 0, y: 0, width: N, height: N }, {});
            const boxes: NodeBox[] = [];
            collectBoxes(stage as never, "", boxes, true);
            const px = await one.draw((stage as unknown as { _scene3D(): Scene3D })._scene3D());
            for (const channel of [0, 1]) {
                let [left, right, top, bottom] = [N, 0, N, 0];
                for (let i = 0; i < N * N; i++) {
                    if (px[i * 4 + channel]! < 200 || px[i * 4 + 1 - channel]! > 60) continue;
                    left = Math.min(left, i % N); right = Math.max(right, (i % N) + 1);
                    top = Math.min(top, Math.floor(i / N)); bottom = Math.max(bottom, Math.floor(i / N) + 1);
                }
                const { center, width, height } = boxes.find((b) => b.path === String(channel))!, picked = { ...center, width, height };
                const drawn = { x: (left + right) / 2 - N / 2, y: N / 2 - (top + bottom) / 2, width: right - left, height: bottom - top };
                for (const key of ["x", "y", "width", "height"] as const) expect(Math.abs(drawn[key] - picked[key]), `${name}, ${key} of ${channel}: ${drawn[key]} for ${picked[key]}`).toBeLessThan(2.5);
            }
        }
        one.free();
    });
});

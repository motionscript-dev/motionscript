import { afterEach, describe, expect, it } from "vitest";
import { Env, environmentData3D, Graphics3D, Mat, Post, type AssetManifest, type CompositionDocument, type Environment3D, type Material3D, type NodeConstructor, type RenderIssue } from "@motionscript/core";
import { component3d } from "@motionscript/core/sdk";
import { comp, node } from "./document.fixtures";
import { AMBER_HDR, DRACO_QUAD, MESHOPT_QUAD, SKINNED_QUAD } from "./models-3d.fixtures";
import { createBrowserEngine } from "../src/engine";

/** Files a 3D scene reads (models and panoramas) and the post passes of its own, in a browser. */

/** `to`, half of the way there from `from`. */
const between = (from: Environment3D, to: Environment3D) => ({ ...environmentData3D(to)!, blend: { from: environmentData3D(from)!, amount: 0.5 } }) as unknown as Environment3D;

const VIEWPORT = { width: 96, height: 64 };
const FPS = 10;
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };

const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

async function open(draw: (ctx: { environment(e: unknown): void; light(l: unknown): void; draw(g: Graphics3D): void; declaring?: boolean; time: { elapsed: number } }) => void, stage: Record<string, unknown> = {}, seconds = 1) {
    const document_: CompositionDocument = comp(
        [
            node("bg", "rect", { width: "fill", height: "fill", fill: "#101418" }),
            node("view", "canvas3d", { width: "fill", height: "fill", fill: [], orbit: 90, elevation: 0, distance: 4, fov: 45, tone: null, environment: null, shadows: false, ...stage }, null, 1),
            node("it", "probe", {}, "view"),
        ] as never,
        [],
        seconds,
    );
    const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: FPS, manifest: MANIFEST, nodes: { probe: component3d({ key: "probe", render: draw as never }) as unknown as NodeConstructor } });
    const canvas = document.createElement("canvas");
    canvas.width = VIEWPORT.width;
    canvas.height = VIEWPORT.height;
    document.body.appendChild(canvas);
    const session = engine.open({ document: document_, viewport: VIEWPORT, fps: FPS, target: canvas });
    cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
    const issues: RenderIssue[] = [];
    const frame = async (n: number) => {
        const still = await session.image({ frame: { kind: "frame", frame: n }, onIssue: (i: RenderIssue) => issues.push(i) } as never);
        const bitmap = await createImageBitmap(new Blob([still.bytes as BlobPart]));
        const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { willReadFrequently: true })!;
        c.drawImage(bitmap, 0, 0);
        const px = c.getImageData(0, 0, bitmap.width, bitmap.height).data;
        return (x: number, y: number) => [...px.subarray((y * VIEWPORT.width + x) * 4, (y * VIEWPORT.width + x) * 4 + 3)];
    };
    return { issues, frame };
}

const BACKDROP = [0x10, 0x14, 0x18];
const near = (a: number[], b: number[], by = 4) => a.forEach((v, i) => expect(Math.abs(v - b[i]), `${a} is not ${b}`).toBeLessThanOrEqual(by));

describe("a model", () => {
    it("is unpacked, whichever way it is packed", async () => {
        const scene = await open((ctx) => ctx.draw(new Graphics3D().model({ src: MESHOPT_QUAD, position: [-2, 0, 0] }).model({ src: DRACO_QUAD, position: [2, 0, 0] })));
        const at = await scene.frame(0);
        expect(at(24, 32)).toEqual([0, 255, 0]);
        expect(at(72, 32)).toEqual([0, 0, 255]);
        expect(scene.issues).toEqual([]);
    });

    it("is posed by its joints and morph targets at the time it is given", async () => {
        const at = async (clip: string, time: number) => (await (await open((ctx) => ctx.draw(new Graphics3D().model({ src: SKINNED_QUAD, animation: { clip, time } })))).frame(0))(30, 32);
        expect(await at("leave", 0)).toEqual([255, 0, 0]);
        expect(await at("leave", 0.9)).toEqual(BACKDROP);
        expect(await at("shrink", 0.9)).toEqual(BACKDROP);
        expect(await at("shrink", 0.05)).toEqual([255, 0, 0]);
    });
});

describe("a file that can't be loaded", () => {
    it("costs its scene no more than what needed it, and says why", async () => {
        const scene = await open((ctx) => ctx.draw(new Graphics3D().box({ width: 2, height: 2, material: { fill: "#ffffff", maps: { color: "https://nowhere.test/wood.jpg" } } })), { environment: { type: "image", src: "https://nowhere.test/sky.hdr", background: true } });
        const at = await scene.frame(0);
        expect(Math.min(...at(48, 32))).toBeGreaterThan(60);
        near(at(4, 4), BACKDROP);
        expect(scene.issues.map((i) => i.message)).toEqual(expect.arrayContaining([expect.stringContaining("nowhere.test/wood.jpg"), expect.stringContaining("nowhere.test/sky.hdr")]));
        expect(scene.issues).toHaveLength(2);
    });
});

/** The textures environments made, less those destroyed since. */
function count(): Set<GPUTexture> {
    const live = new Set<GPUTexture>();
    const { createTexture } = GPUDevice.prototype, { destroy } = GPUTexture.prototype;
    GPUDevice.prototype.createTexture = function (...args) {
        const texture = createTexture.apply(this, args);
        if (args[0].label?.startsWith("r3d-environment") || args[0].label === "r3d-panorama") live.add(texture);
        return texture;
    };
    GPUTexture.prototype.destroy = function () {
        live.delete(this);
        return destroy.call(this);
    };
    cleanup.push(() => {
        GPUDevice.prototype.createTexture = createTexture;
        GPUTexture.prototype.destroy = destroy;
    });
    return live;
}

describe("a panorama", () => {
    it("lights what it surrounds and is drawn behind it", async () => {
        const scene = await open((ctx) => {
            ctx.environment(Env.image(AMBER_HDR, { background: true }));
            ctx.draw(new Graphics3D().sphere({ radius: 1.2, material: Mat.lit({ fill: "#ffffff", metalness: 1, roughness: 0.3 }) }));
        });
        const at = await scene.frame(0);
        // Linear 0.5 and 0.25, as a screen shows them.
        near(at(4, 4), [188, 137, 0]);
        near(at(48, 32), [188, 137, 0], 12);
        expect(scene.issues).toEqual([]);
    });

    it("leaves no texture behind when it changes", async () => {
        const live = count();
        const sky = Env.shader("fn sky(dir: vec3f) -> vec3f { return vec3f(0.5); }"), picture = Env.image(AMBER_HDR), studio = Env.studio();
        const turns = [studio, picture, sky, between(studio, picture), between(studio, Env.studio({ layout: "rim" })), null];
        const scene = await open((ctx) => {
            const frame = Math.round(ctx.time.elapsed * FPS);
            ctx.environment(ctx.declaring ? picture : turns[Math.floor(frame / 3)] ?? null);
            ctx.draw(new Graphics3D().sphere({ radius: 1.2, position: [frame / 50, 0, 0], fill: "#ffffff" }));
        }, {}, 3);
        const after = async (turn: number) => {
            for (let i = 0; i < 3; i++) await scene.frame(turn * 3 + i);
            return live.size;
        };
        expect(await after(0)).toBe(1);
        expect(await after(1)).toBe(1);
        expect(await after(3)).toBeGreaterThan(1);
        expect(await after(4)).toBeGreaterThan(1);
        expect(await after(0)).toBe(1);
        expect(await after(5)).toBe(0);
    });

    it("lets go of a picture as uploaded once a frame has read it, and of a change's map when its size does", async () => {
        const live = count();
        const labelled = (label: string) => [...live].filter((t) => t.label === label).length;
        const picture = Env.image(AMBER_HDR);
        // The map between two is as large as the larger: a studio's is larger than a small picture's.
        const large = between(Env.studio(), picture), small = between({ ...picture, rotation: [0, 90, 0] }, picture);
        const scene = await open((ctx) => {
            const frame = Math.round(ctx.time.elapsed * FPS);
            ctx.environment(ctx.declaring || frame === 0 ? picture : frame % 2 ? large : small);
            ctx.draw(new Graphics3D().sphere({ radius: 1.2, position: [frame / 50, 0, 0], fill: "#ffffff" }));
        }, {}, 3);
        await scene.frame(0);
        expect(labelled("r3d-environment")).toBe(1);
        // No frame has to follow.
        expect(labelled("r3d-panorama")).toBe(0);
        for (let frame = 1; frame <= 12; frame++) await scene.frame(frame);
        // The picture's and the change's own.
        expect(labelled("r3d-environment")).toBe(2);
    });
});

describe("the built-in post passes", () => {
    const walls = (material: Material3D) => new Graphics3D()
        .plane({ width: 20, height: 20, rotation: [-90, 0, 0], material })
        .box({ width: 2, height: 2, depth: 2, position: [0, 1, 0], material });
    const open_ = (props: { post?: unknown; indirect?: unknown }, material: Material3D = Mat.lit({ lighting: { type: "unlit" }, fill: "#ffffff" })) => open((ctx) => {
        // A matte white surface under it is white.
        ctx.light({ type: "ambient", intensity: 1 });
        ctx.draw(walls(material));
    }, { ...props, elevation: 30, distance: 6, fov: 45 });
    const darkest = (at: (x: number, y: number) => number[]) => {
        let low = 255;
        for (let y = 20; y < 60; y++) for (let x = 20; x < 76; x++) low = Math.min(low, at(x, y)[0]);
        return low;
    };

    it("darken creases, and leave what is open or unlit alone", async () => {
        const matte = Mat.lit({ fill: "#ffffff" });
        const indirect = { reach: 1, strength: 1.5, bounce: 0 };
        expect(darkest(await (await open_({}, matte)).frame(0))).toBeGreaterThan(250);
        const at = await (await open_({ indirect }, matte)).frame(0);
        expect(darkest(at)).toBeLessThan(225);
        expect(at(48, 62)[0]).toBeGreaterThan(245);
        expect(darkest(await (await open_({ indirect })).frame(0))).toBe(255);
    });

    it("draw a line around each object in the colour asked for", async () => {
        const at = await (await open_({ post: Post.outline({ color: "#ff0000", thickness: 2 }) })).frame(0);
        let red = 0;
        for (let y = 0; y < 64; y++) for (let x = 0; x < 96; x++) {
            const [r, g] = at(x, y);
            if (r > 200 && g < 60) red++;
        }
        expect(red).toBeGreaterThan(40);
        expect(red).toBeLessThan(900);
        expect(at(48, 30)).toEqual([255, 255, 255]);
    });

    it("blur what is out of focus", async () => {
        const edge = async (focus: number) => {
            const scene = await open((ctx) => ctx.draw(new Graphics3D().box({ width: 2, height: 8, depth: 0.1, material: Mat.lit({ lighting: { type: "unlit" }, fill: "#ffffff" }) })), { fStop: 1, focus });
            const at = await scene.frame(0);
            let soft = 0;
            for (let x = 0; x < 96; x++) if (at(x, 32)[0] > 30 && at(x, 32)[0] < 240) soft++;
            return soft;
        };
        const sharp = await edge(4);
        expect(await edge(0.3)).toBeGreaterThan(sharp + 4);
    });
});

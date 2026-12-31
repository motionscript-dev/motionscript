import { afterEach, describe, expect, it } from "vitest";
import { commands } from "vitest/browser";
import { Env, Graphics3D, Post, type AssetManifest, type CompositionDocument, type FrameSampling, type NodeConstructor, type RenderIssue } from "@motionscript/core";
import { component3d } from "@motionscript/core/sdk";
import { comp, node } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

/** A glossy floor, a few objects and a moving camera: a mirror plane and screen-space reflections draw what they should and nothing else. */

const VIEWPORT = { width: 192, height: 128 };
const FPS = 10;
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };
// Grey, so that only the objects have a colour to find in the floor.
const SKY = "fn sky(dir: vec3f) -> vec3f { return mix(vec3f(0.02), vec3f(0.2), saturate(dir.y)); }";
// REFLECTION_STILLS=1 writes each still to test/__stills__ to be looked at.
const SAVE = import.meta.env.REFLECTION_STILLS === "1";

const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

interface Floor { roughness?: number; mirror?: number; mirrorFade?: number }

const room = (floor: Floor) => component3d({
    key: "room",
    render: (ctx) => {
        ctx.environment(Env.shader(SKY));
        ctx.light({ type: "sun", intensity: 0.8, orbit: 53, elevation: 50 });
        ctx.light({ type: "ambient", intensity: 0.1 });
        const g3 = new Graphics3D();
        g3.plane({ width: 14, height: 14, rotation: [-90, 0, 0], fill: "#151515", roughness: floor.roughness ?? 0.05, material: floor.mirror === undefined ? {} : { mirror: { amount: floor.mirror, fade: floor.mirrorFade } } });
        g3.sphere({ radius: 0.7, position: [-1.4, 0.7, 0], fill: "#e02020", roughness: 0.4 });
        g3.box({ width: 1.2, height: 1.2, depth: 1.2, position: [1.3, 0.6, 0.4], rotation: [0, 30, 0], fill: "#20c040", roughness: 0.5 });
        g3.torusKnot({ radius: 0.5, thickness: 0.16, position: [0, 1.3, -1.8], fill: "#3050f0", roughness: 0.3 });
        // Under the floor: a reflection must never show it.
        g3.box({ width: 3, height: 0.5, depth: 3, position: [0, -1, 0], material: { lighting: { type: "unlit" } }, fill: "#ffff00" });
        ctx.draw(g3);
    },
});

async function open(floor: Floor, stage: Record<string, unknown> = {}) {
    const document_: CompositionDocument = comp(
        [
            node("bg", "rect", { width: "fill", height: "fill", fill: "#000000" }),
            node("view", "canvas3d", { shadows: false, width: "fill", height: "fill", fill: [], orbit: 20, elevation: 14, distance: 7, fov: 45, ...stage }, null, 1),
            node("it", "room", {}, "view"),
        ] as never,
        [{ target: "view", args: { orbit: 70, elevation: 28 }, duration: 2 }],
    );
    const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: FPS, manifest: MANIFEST, nodes: { room: room(floor) as NodeConstructor } });
    const canvas = document.createElement("canvas");
    canvas.width = VIEWPORT.width;
    canvas.height = VIEWPORT.height;
    document.body.appendChild(canvas);
    const session = engine.open({ document: document_, viewport: VIEWPORT, fps: FPS, target: canvas });
    cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
    const issues: RenderIssue[] = [];
    const frame = async (n: number, name?: string, sampling?: FrameSampling) => {
        const still = await session.image({ frame: { kind: "frame", frame: n }, sampling, onIssue: (i: RenderIssue) => issues.push(i) } as never);
        if (SAVE && name) await commands.writeFile(`./__stills__/${name}.f${n}.png`, base64(still.bytes as Uint8Array), "base64");
        const bitmap = await createImageBitmap(new Blob([still.bytes as BlobPart]));
        const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { willReadFrequently: true })!;
        c.drawImage(bitmap, 0, 0);
        return c.getImageData(0, 0, bitmap.width, bitmap.height).data;
    };
    return { issues, frame };
}

function base64(bytes: Uint8Array) {
    let s = "";
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
}

/** Pixels of the bottom third, where only the floor is, whose colour leans to the given channel. */
function leaning(px: Uint8ClampedArray, channel: 0 | 1 | 2, rows = [Math.floor(VIEWPORT.height * 2 / 3), VIEWPORT.height]) {
    let n = 0;
    for (let y = rows[0]; y < rows[1]; y++) {
        for (let x = 0; x < VIEWPORT.width; x++) {
            const i = (y * VIEWPORT.width + x) * 4;
            const v = px[i + channel];
            const others = [0, 1, 2].filter((c) => c !== channel).map((c) => px[i + c]);
            if (v > 24 && v > 1.6 * Math.max(...others)) n++;
        }
    }
    return n;
}

/** Of the lower half, the floor's: above it the edge between the red ball and the green box is yellow too. */
const yellow = (px: Uint8ClampedArray) => {
    let n = 0;
    for (let i = px.length / 2; i < px.length; i += 4) if (px[i] > 120 && px[i + 1] > 120 && px[i + 2] < 60) n++;
    return n;
};

/** How much neighbouring pixels of the floor differ: a blurred reflection has less of it. */
function detail(px: Uint8ClampedArray) {
    let sum = 0;
    for (let y = Math.floor(VIEWPORT.height / 2); y < VIEWPORT.height - 1; y++) {
        for (let x = 0; x < VIEWPORT.width - 1; x++) {
            const i = (y * VIEWPORT.width + x) * 4;
            for (let c = 0; c < 3; c++) sum += Math.abs(px[i + c] - px[i + 4 + c]) + Math.abs(px[i + c] - px[i + VIEWPORT.width * 4 + c]);
        }
    }
    return sum;
}

describe("3D reflections", () => {
    it("a mirror floor shows the objects on it as the camera moves, and nothing under it", async () => {
        const plain = await open({});
        const mirror = await open({ mirror: 1 });
        for (const n of [0, 10, 20]) {
            const before = await plain.frame(n, "plain");
            const after = await mirror.frame(n, "mirror");
            expect(leaning(after, 0) + leaning(after, 1) + leaning(after, 2)).toBeGreaterThan(leaning(before, 0) + leaning(before, 1) + leaning(before, 2) + 200);
            expect(yellow(after)).toBe(0);
        }
        expect(mirror.issues).toEqual([]);
    });

    it("blurs the reflection by the floor's roughness, and fades it with height", async () => {
        const sharp = await (await open({ mirror: 1, roughness: 0.02 })).frame(10, "sharp");
        const rough = await (await open({ mirror: 1, roughness: 0.5 })).frame(10, "rough");
        expect(detail(rough)).toBeLessThan(detail(sharp) * 0.8);
        const faded = await (await open({ mirror: 1, roughness: 0.02, mirrorFade: 0.4 })).frame(10, "faded");
        expect(leaning(faded, 2)).toBeLessThan(leaning(sharp, 2) / 2);
    });

    it("traces glossy surfaces on screen with ssr, falling back to the sky", async () => {
        const plain = await open({});
        const ssr = await open({}, { post: [Post.ssr()] });
        for (const n of [0, 20]) {
            const before = await plain.frame(n, "plain");
            const after = await ssr.frame(n, "ssr");
            expect(leaning(after, 0) + leaning(after, 1)).toBeGreaterThan(leaning(before, 0) + leaning(before, 1) + 100);
            expect(yellow(after)).toBe(0);
        }
        expect(ssr.issues).toEqual([]);
    });

    it("hold still under the sub-pixel jitter of an export's samples", async () => {
        for (const [name, scene] of [["mirror", await open({ mirror: 1 })], ["ssr", await open({}, { post: [Post.ssr()] })]] as const) {
            const one = await scene.frame(10);
            const many = await scene.frame(10, `${name}-sampled`, { samples: 8 });
            let diff = 0;
            for (let i = 0; i < one.length; i += 4) diff += Math.abs(one[i] - many[i]) + Math.abs(one[i + 1] - many[i + 1]) + Math.abs(one[i + 2] - many[i + 2]);
            expect(diff / (one.length / 4) / 3).toBeLessThan(3);
            const kept = (px: Uint8ClampedArray) => leaning(px, 0) + leaning(px, 1) + leaning(px, 2);
            expect(kept(many)).toBeGreaterThan(kept(one) * 0.8);
            expect(yellow(many)).toBe(0);
            if (SAVE) await scene.frame(10, `${name}-shutter`, { samples: 8, shutter: true });
        }
    });

    it("reports a mirror on a surface that is not flat", async () => {
        const ball = component3d({ key: "room", render: (ctx) => ctx.draw(new Graphics3D().sphere({ radius: 1, material: { mirror: {} } })) });
        const document_: CompositionDocument = comp([node("view", "canvas3d", { shadows: false, width: "fill", height: "fill" }), node("it", "room", {}, "view")] as never, [], 1);
        const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: FPS, manifest: MANIFEST, nodes: { room: ball as NodeConstructor } });
        const session = engine.open({ document: document_, viewport: VIEWPORT, fps: FPS });
        cleanup.push(() => { session.dispose(); engine.dispose(); });
        const issues: RenderIssue[] = [];
        await session.image({ frame: { kind: "frame", frame: 0 }, onIssue: (i: RenderIssue) => issues.push(i) } as never);
        expect(issues.map((i) => i.message).join("\n")).toMatch(/flat mesh/);
    });
});

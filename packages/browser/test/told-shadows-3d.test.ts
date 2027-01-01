import { afterEach, describe, expect, it } from "vitest";
import { Graphics3D, Light, Lighting, Mat, type AssetManifest, type CompositionDocument, type FrameSampling, type NodeConstructor, type RenderIssue } from "@motionscript/core";
import { component3d } from "@motionscript/core/sdk";
import { comp, node } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

/** What a script is told of a light's shadow in a browser: a share of it, from 0 to 1, in every sample of a still. */

const VIEWPORT = { width: 192, height: 128 };
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };
const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

// Red for what is no share, blue for what is dark.
const TELL = "fn tell(a: f32) -> vec3f { return vec3f(select(1.0, 0.0, a >= -0.0001 && a <= 1.0001), 0.0, select(0.0, 1.0, a < 0.5)); }\n";
const each = Mat.lit({ lighting: Lighting.shader(`${TELL}fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f { return tell(l.shadow); }\nfn bounce(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { return vec3f(0.0); }`) });
const all = Mat.lit({ lighting: Lighting.shader(`${TELL}fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { var c = vec3f(0.0); for (var i = 0u; i < light_count(); i++) { c += tell(light_here(i).shadow); } return c; }`) });
const own = Mat.shader(`${TELL}fn shade(in: SurfaceIn) -> vec4f { return vec4f(tell(main_light(in).shadow), 1.0); }`);
const scene = (a: typeof each, b: typeof all, c: typeof own) => new Graphics3D().plane({ width: 6, height: 6, rotation: [-90, 0, 0], position: [0, -0.5, 0], material: a as never })
    .sphere({ radius: 0.4, segments: 48, position: [-0.45, -0.1, 0], material: b as never }).box({ width: 0.5, height: 0.7, depth: 0.5, position: [0.5, -0.16, 0], rotation: [8, 30, 4], material: c as never });

const LIGHTS: Record<string, object> = {
    sun: { type: "sun", orbit: 20, elevation: 15, intensity: 1, size: 4 },
    lamp: { type: "lamp", position: [-1.2, 0.5, 0.6], intensity: 1, size: 0.3 },
    spot: { type: "spot", position: [-1.2, 0.5, 0.6], target: [0, 0, 0], angle: 50, intensity: 1, size: 0.3 },
    "soft box": { type: "softBox", width: 1, height: 1, position: [-1, 1, 1], target: [0, 0, 0], intensity: 1 },
    "soft box that grazes": { type: "softBox", width: 1, height: 1, position: [-1.3, 0.3, 0.2], target: [0, 0.2, 0], intensity: 1 },
};
const matt = Mat.lit({ fill: "#ffffff", roughness: 1 });
const DRAWN: Array<[name: string, light: object, g: Graphics3D]> = Object.entries(LIGHTS).flatMap(([name, light]) => [
    [`${name}, by what it lights`, light, scene(each, all, own)],
    [`${name}, by its own script`, { ...light, shadow: Light.shader(`${TELL}fn shadow(in: ShadowIn) -> vec3f { return tell(in.lit) * 20.0; }`) }, scene(matt as never, matt as never, matt as never)],
] as Array<[string, object, Graphics3D]>);

describe("what a script is told of a shadow", () => {
    it.each(DRAWN)("is a share of the %s", { timeout: 120_000 }, async (_name, light, g) => {
        const probe = component3d({ key: "probe", render: (ctx) => { ctx.draw(g); } });
        const document_ = comp([
            node("view", "canvas3d", { shadows: true, environment: null, width: "fill", height: "fill", fill: "#000000", orbit: 90, elevation: 20, distance: 3, fov: 45, tone: null, indirect: false, lights: [light] }, null, 0),
            node("it", "probe", {}, "view"),
        ] as never, [], 1) as CompositionDocument;
        const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: 10, manifest: MANIFEST, nodes: { probe: probe as unknown as NodeConstructor } });
        const canvas = document.createElement("canvas");
        Object.assign(canvas, VIEWPORT);
        document.body.appendChild(canvas);
        const session = engine.open({ document: document_, viewport: VIEWPORT, fps: 10, target: canvas });
        cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
        for (const sampling of [{ samples: 1 }, undefined, { samples: 8 }] as Array<FrameSampling | undefined>) {
            const issues: RenderIssue[] = [];
            const still = await session.image({ frame: { kind: "frame", frame: 0 }, sampling, onIssue: (i: RenderIssue) => issues.push(i) } as never);
            const bitmap = await createImageBitmap(new Blob([still.bytes as BlobPart]));
            const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { willReadFrequently: true })!;
            c.drawImage(bitmap, 0, 0);
            const px = c.getImageData(0, 0, bitmap.width, bitmap.height).data;
            const over = (from: number) => px.filter((v, i) => i % 4 === from && v > 25).length;
            expect(issues).toEqual([]);
            expect(over(0), JSON.stringify(sampling)).toBe(0);
            expect(over(2)).toBeGreaterThan(50);
        }
    });
});

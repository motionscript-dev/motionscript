import { afterEach, describe, expect, it } from "vitest";
import { Fog, Graphics3D, Lighting, Mat, Post, type AssetManifest, type CompositionDocument, type NodeConstructor, type RenderIssue } from "@motionscript/core";
import { component3d } from "@motionscript/core/sdk";
import { comp, node } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

/** More than sixteen lights in a browser: every kind of material compiles for them, and is lit as it is by few. */

const VIEWPORT = { width: 96, height: 64 };
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };
const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

const FEW = [
    { type: "lamp", position: [-0.8, 0.5, 1.2], intensity: 0.6, distance: 4, shadow: false, color: "#ff9040" },
    { type: "lamp", position: [0.9, 0.2, 1], intensity: 0.6, shadow: false, color: "#60a0ff" },
    { type: "spot", position: [0, 1.5, 1.5], target: [0, 0, 0], angle: 40, intensity: 0.4, shadow: false },
    { type: "lamp", position: [0.2, 1.2, 1.6], intensity: 0.6, shadow: true },
];
const IDLE = Array.from({ length: 17 }, (_, i) => ({ type: "lamp", position: [900 + i, 0, 0], distance: 1, intensity: 0.1, shadow: false }));
const checks = { width: 8, height: 8, wrapS: "repeat", wrapT: "repeat", data: Uint8Array.from({ length: 256 }, (_, i) => (i % 4 === 3 || ((i >> 2) + (i >> 5)) % 2 ? 255 : 90)) } as const;

const lit = (o: object = {}) => Mat.lit({ fill: "#c0a080", roughness: 0.4, ...o });
const body = (g: Graphics3D, material: object) => g.plane({ width: 3, height: 2, position: [0, 0, -0.5], material: material as never }).sphere({ radius: 0.6, material: material as never });
const DRAWN: Record<string, [draw: (g: Graphics3D) => Graphics3D, stage?: object]> = {
    "lit, with maps": [(g) => body(g, lit({ maps: { color: checks }, coat: { amount: 1 }, sheen: { amount: 0.5, color: "#ffffff" } }))],
    toon: [(g) => body(g, Mat.lit({ fill: "#c0a080", lighting: Lighting.toon() }))],
    "light inside": [(g) => body(g, lit({ subsurface: { radius: 0.1 } }))],
    glass: [(g) => body(g, lit({ glass: { amount: 1 } }))],
    "a script for one light, with a picture": [(g) => body(g, lit({ lighting: Lighting.shader("fn respond(in: SurfaceIn, s: Surface, l: Light) -> vec3f { return s.color * l.color * l.shadow * sample_ink(in.uv * 3.0).rgb * max(dot(s.normal, l.direction), 0.0); }", { textures: { ink: checks } }) }))],
    "a script for all light, with a picture": [(g) => body(g, lit({ lighting: Lighting.shader("fn lighting(in: SurfaceIn, s: Surface, around: vec3f) -> vec3f { var c = around; for (var i = 0u; i < light_count(); i++) { let l = light_here(i); c += s.color * l.color * l.shadow * sample_ink(in.uv * 3.0).rgb * max(dot(s.normal, l.direction), 0.0); } return c; }", { textures: { ink: checks } }) }))],
    "a surface of its own": [(g) => body(g, Mat.shader("fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = light_at(in.world) * 0.3; return s; }"))],
    "a colour of its own": [(g) => body(g, Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return vec4f(light_at(in.world) * 0.3, 1.0); }"))],
    "a volume": [(g) => g.volume({ width: 1.6, height: 1.6, depth: 1.6, material: Mat.volume("fn medium(in: VolumeIn) -> Medium { var m = new_medium(in); m.density = 0.8; return m; }", { steps: 16 }) })],
    air: [(g) => body(g, lit()), { fog: Fog.volume("fn medium(in: VolumeIn) -> Medium { var m = new_medium(in); m.density = 0.1; return m; }", { reach: 8, steps: 16 }) }],
    "a pass over the picture": [(g) => body(g, lit()), { post: [Post.shader("fn post(in: PostIn) -> vec4f { return vec4f(light_at(vec3f(in.uv * 2.0 - 1.0, 0.0)) * 0.2 * in.shadow, 1.0); }")] }],
    "a mirror, and light off things": [(g) => g.plane({ width: 3, height: 2, position: [0, 0, -0.7], material: lit({ mirror: { amount: 0.5 } }) }).sphere({ radius: 0.6, material: lit() }), { indirect: {} }],
};

async function drawn(draw: (g: Graphics3D) => Graphics3D, stage: object): Promise<Uint8ClampedArray> {
    const probe = component3d({ key: "probe", render: (ctx) => { ctx.draw(draw(new Graphics3D())); } });
    const document_ = comp([
        node("view", "canvas3d", { shadows: true, environment: null, width: "fill", height: "fill", fill: "#000000", orbit: 90, elevation: 5, distance: 3, fov: 45, tone: null, indirect: false, ...stage }, null, 0),
        node("it", "probe", {}, "view"),
    ] as never, [], 1) as CompositionDocument;
    const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: 10, manifest: MANIFEST, nodes: { probe: probe as unknown as NodeConstructor } });
    const canvas = document.createElement("canvas");
    Object.assign(canvas, VIEWPORT);
    document.body.appendChild(canvas);
    const session = engine.open({ document: document_, viewport: VIEWPORT, fps: 10, target: canvas });
    cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
    const issues: RenderIssue[] = [];
    const still = await session.image({ frame: { kind: "frame", frame: 0 }, onIssue: (i: RenderIssue) => issues.push(i) } as never);
    const bitmap = await createImageBitmap(new Blob([still.bytes as BlobPart]));
    const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { willReadFrequently: true })!;
    c.drawImage(bitmap, 0, 0);
    expect(issues).toEqual([]);
    return c.getImageData(0, 0, bitmap.width, bitmap.height).data;
}

describe("more than sixteen lights", () => {
    it.each(Object.keys(DRAWN))("light %s as few do", { timeout: 120_000 }, async (name) => {
        const [draw, stage] = DRAWN[name]!;
        const alone = await drawn(draw, { ...stage, lights: FEW }), beside = await drawn(draw, { ...stage, lights: [...IDLE, ...FEW] });
        const seen = alone.filter((_, i) => i % 4 !== 3);
        expect(seen.reduce((sum, v) => sum + v, 0) / seen.length).toBeGreaterThan(4);
        expect(alone.reduce((most, v, i) => Math.max(most, Math.abs(v - beside[i]!)), 0)).toBeLessThanOrEqual(name === "toon" ? 4 : 1);
    });
});

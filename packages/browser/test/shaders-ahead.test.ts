import { afterEach, describe, expect, it, vi } from "vitest";
import type { Engine } from "@motionscript/core";
import { comp, node, project, track } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

const VIEWPORT = { width: 96, height: 64 };
const FPS = 10;

const WAVES = `struct Params { height: f32 }
fn vertex(in: VertexIn) -> Vertex { var v = new_vertex(in); v.position.y += sin(v.position.x * 8.0) * u.height; return v; }
fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(0.1, 0.4, 0.8); return s; }`;

const document = project([track("t", comp([
    node("view", "canvas3d", { width: "fill", height: "fill", distance: 5, fov: 45, shadows: true, lights: [{ type: "sun", shadow: true }] }),
    node("ball", "sphere3d", { radius: 0.6, x: -0.7, coat: { amount: 1 } }, "view"),
    node("sea", "plane3d", { width: 2, height: 2, material: { type: "surface", source: WAVES, uniforms: { height: 0.1 } } }, "view", 1),
    node("paper", "rect", { width: 20, height: 20, fill: { type: "shader", source: "fn fill(in: FillIn) -> vec4f { return vec4f(in.uv, 0.5, 1.0); }" } }),
] as never, [], 1))]);

/** Every pipeline asked for from now on, whether the page waits for it or not. */
function watch() {
    const asked: string[] = [];
    const { createRenderPipeline, createRenderPipelineAsync } = GPUDevice.prototype;
    vi.spyOn(GPUDevice.prototype, "createRenderPipeline").mockImplementation(function (this: GPUDevice, of) {
        return createRenderPipeline.call(this, of);
    });
    vi.spyOn(GPUDevice.prototype, "createRenderPipelineAsync").mockImplementation(function (this: GPUDevice, of) {
        asked.push(`${of.label ?? ""} ${of.fragment?.entryPoint ?? ""}`);
        return createRenderPipelineAsync.call(this, of);
    });
    return asked;
}

const start = () => createBrowserEngine({ viewport: VIEWPORT, fps: FPS, manifest: { image: {}, video: {}, audio: {}, font: {} } });

/** The document's first frame on a canvas, and what `after` makes of its session. */
async function drawn<T>(engine: Engine, after: (session: ReturnType<Engine["open"]>, picture: string) => T): Promise<T> {
    const target = Object.assign(window.document.createElement("canvas"), VIEWPORT);
    window.document.body.append(target);
    const session = engine.open({ document, viewport: VIEWPORT, fps: FPS, target });
    try {
        await session.seekFrame(0);
        await vi.waitFor(() => expect(session.surface.shown).toBe(true), { timeout: 60_000, interval: 20 });
        expect(session.controller.buildErrors).toEqual([]);
        return after(session, session.surface.screenshot?.() ?? "");
    } finally {
        session.dispose();
        target.remove();
    }
}

afterEach(() => vi.restoreAllMocks());

describe("what a session was drawn with", { timeout: 120_000 }, () => {
    it("is compiled before the document is opened again, and draws the same", async () => {
        const first = await start();
        const { list, picture } = await drawn(first, (session, picture) => ({ list: structuredClone(session.shaderList()!), picture }));
        first.dispose();
        expect(picture).toContain("data:image/png");

        const engine = await start();
        try {
            const asked = watch();
            await engine.prepareShaders(list, { idle: true });
            const ahead = asked.filter((what) => /^(r3d|user)/.test(what));
            expect(ahead.length).toBeGreaterThan(3);
            // The sea's own: what `fn vertex` moves has a shadow of its own.
            expect(ahead.filter((what) => what.startsWith("user-shadow"))).toHaveLength(1);
            asked.length = 0;
            const again = await drawn(engine, (_, picture) => ({ picture, asked: asked.filter((what) => ahead.includes(what)) }));
            expect(again).toEqual({ picture, asked: [] });
        } finally {
            engine.dispose();
        }
    });

    it("is of no use to another build, nor asked for once it isn't wanted", async () => {
        const first = await start();
        const list = await drawn(first, (session) => session.shaderList()!);
        first.dispose();

        const engine = await start();
        try {
            const asked = watch();
            await engine.prepareShaders({ ...list, build: "another" });
            await engine.prepareShaders(list, { signal: AbortSignal.abort() });
            expect(asked).toEqual([]);
        } finally {
            engine.dispose();
        }
    });
});

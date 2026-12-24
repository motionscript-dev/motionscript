import { afterEach, expect, it, vi } from "vitest";
import { Graphics3D, Registry, type Session, Solid } from "@motionscript/core";
import { component3d } from "@motionscript/core/sdk";
import { comp, node } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";
import { exportScreenshot } from "../src/screenshot";
import { exportVideo } from "../src/exporter";
import { exportVideoNative } from "../src/native-export";
import { exportVideoParallel } from "../src/parallel/export-parallel";
import { localLane } from "../src/parallel/lanes";

/**
 * Whatever draws asks for the solid modeler where it was told to. The file is refused here: one that
 * loads is kept for the page, and nothing would ask for it again.
 */

const Cut = component3d({
    key: "cut",
    render: (ctx) => ctx.draw(new Graphics3D().shape(Solid.box().subtract(Solid.sphere({ radius: 0.6 })), { fill: "red" })),
});
const document = comp([node("view", "canvas3d", { width: "fill", height: "fill" }, null, 1), node("it", "cut", {}, "view")] as never, [] as never);

const load = globalThis.fetch;
afterEach(() => vi.unstubAllGlobals());

async function asked(run: (common: Parameters<typeof exportVideo>[0]) => Promise<unknown>): Promise<Set<string>> {
    const urls = new Set<string>();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (!url.includes("ms_model")) return load(input, init);
        urls.add(url.replace(location.origin, ""));
        return new Response(null, { status: 404 });
    });
    await run({
        document, registry: new Registry({ nodes: { cut: Cut } } as never), viewport: { width: 96, height: 96 }, fps: 10,
        includeAudio: false, returnBytes: true, onIssue: () => { },
    } as never);
    return urls;
}

async function inSession(c: Parameters<typeof exportVideo>[0], modelerWasmUrl: string, run: (session: Session) => Promise<unknown>) {
    const engine = await createBrowserEngine({ modelerWasmUrl, nodes: { cut: Cut } as never });
    const session = engine.open({ document: c.document, viewport: c.viewport, fps: c.fps });
    try {
        await run(session);
    } finally {
        session.dispose();
        engine.dispose();
    }
}

const cases: [string, (common: Parameters<typeof exportVideo>[0], modelerWasmUrl: string) => Promise<unknown>][] = [
    ["exportScreenshot", (c, modelerWasmUrl) => exportScreenshot({ ...c, frame: 0, modelerWasmUrl } as never)],
    ["exportVideo", (c, modelerWasmUrl) => exportVideo({ ...c, modelerWasmUrl })],
    ["exportVideoNative", (c, modelerWasmUrl) => exportVideoNative({ ...c, modelerWasmUrl, transport: { effects: [], write: async () => { }, finish: async () => { } } } as never)],
    ["exportVideoParallel", (c, modelerWasmUrl) => exportVideoParallel({ ...c, modelerWasmUrl, lanes: [localLane({ registry: c.registry, modelerWasmUrl })] } as never)],
    ["a session's still", (c, modelerWasmUrl) => inSession(c, modelerWasmUrl, (session) => session.image())],
    ["a session's video", (c, modelerWasmUrl) => inSession(c, modelerWasmUrl, (session) => session.export({ includeAudio: false }))],
];

it.each(cases)("%s loads the modeler from the URL it was given", async (name, run) => {
    const url = `/cdn/${name.replace(/\W/g, "")}/ms_model.wasm`;
    expect([...await asked((common) => run(common, url))]).toEqual([url]);
});

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { commands } from "vitest/browser";
import { Graphics3D, Solid, type AssetManifest, type CompositionDocument, type NodeConstructor, type RenderIssue } from "@motionscript/core";
import { component3d, Types } from "@motionscript/core/sdk";
import { comp, node } from "./document.fixtures";
import { createBrowserEngine } from "../src/engine";

/** Solids that need the modeler: when its file is loaded, what a frame shows, and what is said when it can't be. */

const VIEWPORT = { width: 192, height: 192 };
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };
const MODELER = new URL("../../renderer/dist/ms_model.wasm", import.meta.url).href;
// SOLID_STILLS=1 writes each still to test/__stills__ to be looked at.
const SAVE = import.meta.env.SOLID_STILLS === "1";

const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

/** A red wall with a green window per floor cut into it, against black. */
const Tower = component3d({
    key: "tower",
    state: { floors: Types.number(1), broken: Types.boolean(false) },
    render: (ctx, { floors, broken }) => {
        const n = Math.round(floors);
        const wall = Solid.box({ width: 2, height: n, depth: 1, part: "wall" }).move([0, n / 2 - 3, 0]);
        const hole = Solid.box({ width: 1, height: broken ? "tall" as never : 0.5, depth: 0.4, part: "hole" }).named("window").move([0, -2.5, 0.5]);
        ctx.draw(new Graphics3D().mesh(wall.subtract(hole.array({ count: n, step: [0, 1, 0] })), {
            material: { lighting: { type: "unlit" } }, fill: "#ff0000", parts: { hole: { fill: "#00ff00" } },
        }));
    },
});
const Plain = component3d({
    key: "plain",
    render: (ctx) => ctx.draw(new Graphics3D().mesh(Solid.sphere({ part: "ball" }).scale([1, 2, 1]), { material: { lighting: { type: "unlit" } }, parts: { ball: { fill: "#0000ff" } } })),
});

async function open(type: string, props: Record<string, unknown>, options: Record<string, unknown> = {}) {
    const inside = type === "rect" ? node("it", type, props, null, 1) : node("it", type, props, "view");
    const document_: CompositionDocument = comp(
        [
            node("bg", "rect", { width: "fill", height: "fill", fill: "#000000" }),
            node("view", "canvas3d", { shadows: "off", width: "fill", height: "fill", fill: [], orbit: 90, elevation: 0, distance: 10, fov: 45 }, null, 1),
            inside,
        ] as never,
        type === "tower" ? [{ target: "it", args: { floors: 6 }, duration: 1 }] as never : [],
    );
    const nodes = { tower: Tower, plain: Plain } as unknown as Record<string, NodeConstructor>;
    const engine = await createBrowserEngine({ viewport: VIEWPORT, fps: 10, manifest: MANIFEST, nodes, ...options });
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [VIEWPORT.width, VIEWPORT.height];
    document.body.appendChild(canvas);
    const session = engine.open({ document: document_, viewport: VIEWPORT, fps: 10, target: canvas });
    cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
    return async (n: number) => {
        const issues: RenderIssue[] = [];
        const still = await session.image({ frame: { kind: "frame", frame: n }, onIssue: (i: RenderIssue) => issues.push(i) } as never);
        if (SAVE) await commands.writeFile(`./__stills__/solid-${type}.f${n}.png`, btoa(Array.from(still.bytes as Uint8Array, (b) => String.fromCharCode(b)).join("")), "base64");
        const bitmap = await createImageBitmap(new Blob([still.bytes as BlobPart]));
        const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { willReadFrequently: true })!;
        c.drawImage(bitmap, 0, 0);
        return { issues, data: c.getImageData(0, 0, bitmap.width, bitmap.height).data };
    };
}

/** How many green stretches the middle column has: the floors. */
function windows(px: Uint8ClampedArray) {
    let n = 0, on = false;
    for (let y = 0; y < VIEWPORT.height; y++) {
        const i = (y * VIEWPORT.width + VIEWPORT.width / 2) * 4;
        const green = px[i + 1] > 150 && px[i + 1] > px[i] * 1.2;
        if (green && !on) n++;
        on = green;
    }
    return n;
}

let files = 0;
const load = globalThis.fetch;
beforeAll(() => {
    globalThis.fetch = (input, init) => {
        if (String(input instanceof Request ? input.url : input).includes("ms_model")) files++;
        return load(input, init);
    };
});
afterAll(() => {
    globalThis.fetch = load;
});

describe("solids", () => {
    it("load no modeler for a 2D scene, nor for plain shapes", async () => {
        await (await open("rect", { width: 40, height: 40 }))(0);
        const { data, issues } = await (await open("plain", {}))(0);
        expect(issues).toEqual([]);
        expect(data[(96 * 192 + 96) * 4 + 2]).toBeGreaterThan(150);
        expect(files).toBe(0);
    });

    it("are left out with an issue where the modeler does not load", async () => {
        const { data, issues } = await (await open("tower", { floors: 2 }, { modelerWasmUrl: "/nowhere/ms_model.wasm" }))(0);
        expect(windows(data)).toBe(0);
        expect(issues).toHaveLength(1);
        expect(issues[0]).toMatchObject({ kind: "data", feature: "3d:modeler", message: expect.stringMatching(/left out: the modeler did not load/) });
    });

    it("are in the frame that was asked for, whatever was drawn before", async () => {
        const frame = await open("tower", { floors: 1 }, { modelerWasmUrl: MODELER });
        const last = await frame(10);
        expect(last.issues).toEqual([]);
        expect(windows(last.data)).toBe(6);
        expect(windows((await frame(0)).data)).toBe(1);
        expect((await frame(10)).data).toEqual(last.data);
        expect(files).toBe(2);
    });

    it("say which step of a broken one is wrong", async () => {
        const { issues } = await (await open("tower", { floors: 1, broken: true }, { modelerWasmUrl: MODELER }))(0);
        expect(issues).toHaveLength(1);
        expect(issues[0]).toMatchObject({ kind: "data", nodeId: "it" });
        expect(issues[0].message).toContain("subtract > cut 1: array > window (box), height: `height` must be a number");
    });
});

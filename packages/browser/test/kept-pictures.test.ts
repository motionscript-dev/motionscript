import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssetManifest } from "@motionscript/core";
import { createBrowserEngine } from "../src/engine";
import { comp, node } from "./document.fixtures";

/**
 * A session's surface keeps what stays the same between frames as a picture. Whatever happens to a drawing, its pixels
 * have to be those of a surface that keeps nothing.
 */

const FRAME = { width: 160, height: 90 };
const SURFACE = { width: 320, height: 180 };
const MANIFEST: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };
const SETTLED = 30;

type Point = [number, number, number];
type Stroke = { pen: string; points: Point[] } | { erase: true; weight: number; points: Point[] };
interface Frame { strokes: Stroke[]; props?: Record<string, unknown> }
interface Surface {
    frame: unknown;
    whenMounted(): Promise<void>;
    shown: boolean;
    stats(): Record<string, number>;
    backend: { setKeep(on: boolean): void };
}

const line = (i: number, length = 24): Point[] => Array.from({ length }, (_, k) => [
    -0.45 + k * 0.038, Math.sin(k / 4 + i * 0.7) * 0.12 + ((i % SETTLED) / SETTLED - 0.5) * 0.8, 0.4 + 0.5 * Math.abs(Math.sin(k / 5 + i)),
]);
const base = (pens: string[]): Stroke[] => Array.from({ length: SETTLED }, (_, i) => ({ pen: pens[i % pens.length], points: line(i) }));
const across = (length: number, y = 0.1): Point[] => Array.from({ length }, (_, k) => [-0.4 + k * 0.04, y + 0.2 * Math.sin(k / 3), 0.8]);

const PENS = {
    pencil: { weight: 7, fill: "#22202acc", cap: "round", brush: { type: "stamp", tip: "rough", spacing: 0.12, flow: 0.3, grain: "paper", pressure: { size: 0.4, flow: 0.8 } } },
    ink: { weight: 4, fill: "#2050d0", cap: "round" },
    glass: { weight: 8, fill: "#d0205080", brush: { type: "bristle" } },
    water: { weight: 14, fill: "#20a06090", brush: { type: "wash" } },
    marker: { weight: 12, fill: { type: "solid", color: "#ffd000", blend: "multiply" }, brush: { type: "bristle" } },
};

/** A person drawing: a stroke grows, rests, goes on, lands, is taken back, and another cuts into the rest. */
function drawing(pens: string[]): Frame[] {
    const settled = base(pens), at = (strokes: Stroke[], props?: Record<string, unknown>): Frame => ({ strokes, ...(props && { props }) });
    const pen = pens[0], landed = [...settled, { pen, points: across(16) }];
    const cut = (length: number): Stroke => ({ erase: true, weight: 12, points: across(length, -0.1) });
    return [
        at(settled), at(settled), at(settled),
        ...[4, 8, 8, 8, 12, 16].map((n) => at([...settled, { pen, points: across(n) }])),
        at(landed), at(landed),
        ...[5, 9].map((n) => at([...landed, { pen: pens[pens.length - 1], points: across(n, -0.2) }])),
        at(settled), at(settled.slice(0, -2)),
        ...[4, 9, 9, 14].map((n) => at([...settled, cut(n)])),
        ...[4, 9].map((n) => at([...settled, cut(14), { pen, points: across(n, 0.25) }])),
        at(settled, { x: 7.3 }), at(settled, { x: 7.3 }), at(settled, { x: 7.3 }),
    ];
}

const cleanup: Array<() => void> = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

async function open(props: Record<string, unknown>, settled: Stroke[], keep: boolean) {
    const doc = comp([
        node("bg", "rect", { width: "fill", height: "fill", fill: "#f4efe4" }),
        node("sketch", "sketch", { width: 140, height: 80, pens: PENS, strokes: settled, ...props }, null, 1),
        node("over", "rect", { width: 20, height: 10, fill: "#00808080" }, null, 2),
    ] as never, [], 1);
    const canvas = document.createElement("canvas");
    Object.assign(canvas, SURFACE);
    document.body.appendChild(canvas);
    const engine = await createBrowserEngine({ viewport: FRAME, fps: 10, manifest: MANIFEST });
    const session = engine.open({ document: doc, viewport: FRAME, fps: 10, target: canvas });
    cleanup.push(() => { session.dispose(); engine.dispose(); canvas.remove(); });
    const surface = session.surface as unknown as Surface;
    surface.frame = FRAME;
    await session.controller.seek(0);
    await surface.whenMounted();
    surface.backend.setKeep(keep);
    const copy = document.createElement("canvas");
    Object.assign(copy, SURFACE);
    const ctx = copy.getContext("2d", { willReadFrequently: true })!;
    const edit = session.controller.beginEdit();
    const show = (frame: Frame): Uint8ClampedArray => {
        edit.set("1", { strokes: frame.strokes, ...frame.props });
        session.controller.repaint();
        ctx.clearRect(0, 0, copy.width, copy.height);
        ctx.drawImage(canvas, 0, 0);
        return ctx.getImageData(0, 0, copy.width, copy.height).data;
    };
    /** `frame` once it is on the canvas, which waits for the brushes it draws with. */
    const ready = async (frame: Frame) => {
        show(frame);
        await vi.waitFor(() => expect(surface.shown).toBe(true), { timeout: 60_000 });
    };
    return { surface, show, ready };
}

/** How many channels of `a` are off `b`, and the most one is. */
function apart(a: Uint8ClampedArray, b: Uint8ClampedArray): { channels: number; most: number } {
    let channels = 0, most = 0;
    for (let i = 0; i < a.length; i++) {
        if (a[i] === b[i]) continue;
        channels++;
        most = Math.max(most, Math.abs(a[i] - b[i]));
    }
    return { channels, most };
}

/** A layer's texels are read where they lie in its page, which moves as strokes come and go: a pixel here and there rounds the other way. */
const ROUNDING = 1;

describe("pictures kept between frames", () => {
    it.each([
        { name: "pencil and ink", pens: ["pencil", "ink"], props: {} },
        { name: "see-through bristles", pens: ["glass"], props: {} },
        { name: "watercolour", pens: ["water", "ink"], props: {} },
        { name: "a pen that multiplies", pens: ["ink", "marker"], props: {} },
        { name: "a node half there", pens: ["pencil", "water"], props: { opacity: 0.5 } },
        { name: "a node that multiplies", pens: ["pencil", "ink"], props: { blend: "multiply" } },
        // Drawn whole, this one changes by as much about (225, 82) when a stroke lands far from there; a picture stays as it was.
        { name: "a node with an effect", pens: ["pencil", "ink"], props: { blur: 1.5 }, most: 3 },
        { name: "strokes partly off the canvas", pens: ["pencil", "water"], props: { x: 70, y: 40, rotation: 20 } },
    ])("draws $name as it would without them", async ({ pens, props, most = ROUNDING }) => {
        const frames = drawing(pens);
        const kept = await open(props, frames[0].strokes, true), plain = await open(props, frames[0].strokes, false);
        for (const side of [kept, plain]) for (const f of frames) await side.ready(f);
        const blank = plain.show({ strokes: [] });
        let held = 0;
        frames.forEach((frame, i) => {
            const a = kept.show(frame), b = plain.show(frame);
            const off = apart(a, b);
            expect(off.most, `frame ${i}`).toBeLessThanOrEqual(most);
            expect(off.channels / a.length, `frame ${i}`).toBeLessThan(0.0005);
            expect(apart(b, blank).most, `frame ${i} draws something`).toBeGreaterThan(40);
            held += kept.surface.stats().keptMiB > 0 ? 1 : 0;
        });
        expect(held).toBe(frames.length);
        expect(plain.surface.stats().keptMiB).toBe(0);
    }, 120_000);

    it("draws a settled drawing with one copy, and lets go of its pictures once told to", async () => {
        const settled = base(["pencil", "ink"]);
        const { surface, show, ready } = await open({}, settled, true);
        await ready({ strokes: settled });
        for (let i = 0; i < 3; i++) show({ strokes: settled });
        const before = surface.stats();
        expect(before.layers).toBeGreaterThan(8);
        // The copy, and the light shapes over the drawing.
        expect(before.draws).toBeLessThanOrEqual(3);
        expect(before.keptMiB).toBeCloseTo((SURFACE.width * SURFACE.height * 4) / 1024 / 1024, 3);

        surface.backend.setKeep(false);
        show({ strokes: settled });
        expect(surface.stats().keptMiB).toBe(0);
        expect(surface.stats().draws).toBeGreaterThan(20);
    });
});

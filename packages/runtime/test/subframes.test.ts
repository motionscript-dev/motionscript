import { describe, expect, it } from "vitest";
import {
    EMPTY_MANIFEST, ManifestAssetCatalog, NullRenderContext, Registry, SOFT_BOX_SAMPLES,
    type ProjectDocument, type RenderIssue, type RenderSample, type StorageAdapter, type TransformState,
} from "@motionscript/core";
import { drawFrameAt, renderTimeline } from "../src/frame-loop";
import { exportSupersample } from "../src/export-geometry";

const project: ProjectDocument = {
    kind: "project",
    name: "subframes",
    fps: 30,
    viewport: { width: 64, height: 64 },
    tracks: [{
        id: "t",
        duration: 1,
        clip: {
            kind: "composition",
            duration: 1,
            nodes: [{ id: "box", type: "rect", parentId: null, layerOrder: 0, props: { width: 10, height: 10, x: -20 } }],
            commands: [{ id: "slide", type: "to", targetId: "box", at: 0, duration: 1, easing: { kind: "linear" }, args: { x: 20 } }],
        },
    }],
};

const storage = new Proxy({ getDecodePolicy: () => "fast", warmPendingVideo: async () => false } as Record<string, unknown>, {
    get: (target, key) => target[key as string] ?? (() => undefined),
}) as unknown as StorageAdapter;

/** Records what each draw saw: the box's x and the sample it was drawn for. */
class Recorder extends NullRenderContext {
    readonly draws: { x: number; sample: RenderSample | null }[] = [];
    averaged: number[] = [];
    private sample: RenderSample | null = null;
    private added = 0;

    constructor(private readonly averages: boolean, private readonly softBox = false) {
        super();
    }

    override execute(callback: () => void): void {
        callback();
    }

    override transform(state: Partial<TransformState>) {
        if (state.width === 10) this.draws.push({ x: state.x!, sample: this.sample });
        return super.transform(state);
    }

    override beginSamples(): boolean {
        this.added = 0;
        return this.averages;
    }

    override drewSoftBoxShadows(): boolean {
        return this.softBox;
    }

    override setSample(sample: RenderSample | null): void {
        this.sample = sample;
    }

    override addSample(): void {
        this.added++;
    }

    override endSamples(): void {
        this.averaged.push(this.added);
    }
}

async function draw(context: Recorder, sampling?: { samples?: number; shutter?: boolean; shutterAngle?: number }) {
    const issues: RenderIssue[] = [];
    await drawFrameAt({
        project, registry: new Registry(), renderContext: context as never, storageAdapter: storage,
        assetCatalog: new ManifestAssetCatalog(EMPTY_MANIFEST), frame: { kind: "frame", frame: 15 }, sampling,
        onIssue: (issue) => issues.push(issue),
    });
    return issues;
}

describe("drawing a frame as subframes", () => {
    it("averages each sample at its own time across the shutter", async () => {
        const context = new Recorder(true);
        const issues = await draw(context, { samples: 4, shutter: true, shutterAngle: 360 });
        expect(issues).toEqual([]);
        expect(context.averaged).toEqual([4]);
        const xs = context.draws.map((d) => d.x);
        expect(xs).toHaveLength(4);
        // 40 px a second at 30 fps, a whole frame open around frame 15 (x = 0).
        const perFrame = 40 / 30;
        xs.forEach((x, i) => expect(x).toBeCloseTo(perFrame * ((i + 0.5) / 4 - 0.5), 6));
        expect(context.draws.every((d) => d.sample?.count === 4)).toBe(true);
    });

    it("draws the same samples every time", async () => {
        const a = new Recorder(true);
        const b = new Recorder(true);
        await draw(a, { samples: 8, shutter: true });
        await draw(b, { samples: 8, shutter: true });
        expect(b.draws).toEqual(a.draws);
    });

    it("without a shutter, samples the frame's own time", async () => {
        const context = new Recorder(true);
        await draw(context, { samples: 4 });
        expect(context.draws.map((d) => d.x)).toEqual([0, 0, 0, 0]);
        expect(new Set(context.draws.map((d) => `${d.sample!.jitterX},${d.sample!.jitterY}`)).size).toBe(4);
    });

    it("draws once and says so where the renderer cannot average", async () => {
        const context = new Recorder(false);
        const issues = await draw(context, { samples: 16, shutter: true });
        expect(context.draws).toEqual([{ x: 0, sample: null }]);
        expect(context.averaged).toEqual([]);
        expect(issues).toEqual([expect.objectContaining({ kind: "missing", feature: "export:samples" })]);
    });

    it("draws once, as ever, by default", async () => {
        const context = new Recorder(true);
        const issues = await draw(context);
        expect(context.draws).toEqual([{ x: 0, sample: null }]);
        expect(issues).toEqual([]);
    });

    it("averages the shadows of a soft box alone, moving nothing else, unless told to draw once", async () => {
        const context = new Recorder(true, true);
        await draw(context);
        const [first, ...rest] = context.draws;
        expect(first).toEqual({ x: 0, sample: null });
        expect(context.averaged).toEqual([SOFT_BOX_SAMPLES]);
        for (const { x, sample } of rest) expect({ x, ...sample }).toMatchObject({ x: 0, softBoxes: true, jitterX: 0, jitterY: 0, lensX: 0, lensY: 0 });
        expect(new Set(rest.map((d) => `${d.sample!.lightX},${d.sample!.lightY}`)).size).toBe(SOFT_BOX_SAMPLES);

        const once = new Recorder(true, true);
        await draw(once, { samples: 1 });
        expect(once.draws).toHaveLength(1);
        const asked = new Recorder(true, true);
        await draw(asked, { samples: 4 });
        expect(asked.draws.map((d) => d.sample!.softBoxes)).toEqual([undefined, undefined, undefined, undefined]);
    });

    it("draws a video's frames once, soft box or not", async () => {
        const context = new Recorder(true, true);
        await renderTimeline({
            project, registry: new Registry(), renderContext: context as never, storageAdapter: storage,
            assetCatalog: new ManifestAssetCatalog(EMPTY_MANIFEST), frames: { start: 0, end: 2 },
            sink: { start: async () => {}, addFrame: async () => {}, finalize: async () => {} },
        });
        expect(context.draws.map((d) => d.sample)).toEqual([null, null]);
    });
});

describe("exportSupersample", () => {
    it("drops to 1 once the subframes antialias, unless asked", () => {
        expect(exportSupersample(undefined)).toBe(2);
        expect(exportSupersample(undefined, { samples: 2 })).toBe(2);
        expect(exportSupersample(undefined, { samples: 4 })).toBe(1);
        expect(exportSupersample(undefined, { shutter: true })).toBe(1);
        expect(exportSupersample(3, { samples: 16 })).toBe(3);
    });
});

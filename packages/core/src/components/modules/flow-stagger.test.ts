import { describe, expect, it } from "vitest";

import { childView } from "@/components/factory/views";
import { Rect } from "@/components/builtins/geometry/geometry";
import { Registry } from "@/document/registry";
import type { CommandSpec, CompositionDocument } from "@/document/types";
import { TimelineClip } from "@/runtime/clip-snapshot.fixtures";
import { runtimeScope } from "@/runtime/document.fixtures";

import { childStaggerRanks } from "./flow";

const linear = { kind: "linear" };

function built(flow: string, command: Omit<CommandSpec, "targetId" | "id">, count = 3): TimelineClip {
    const doc = {
        kind: "composition",
        nodes: [
            { id: "row", type: "rect", parentId: null, layerOrder: 0, props: { flow, gap: 10, width: "hug", height: "hug" } },
            ...Array.from({ length: count }, (_, i) => ({ id: `c${i}`, type: "rect", parentId: "row", layerOrder: i, props: { width: 100, height: 40 } })),
        ],
        commands: [{ id: "s", targetId: "row", ...command }],
    } as CompositionDocument;
    const clip = new TimelineClip(doc, runtimeScope({ registry: new Registry() }));
    clip.build();
    return clip;
}

interface Pose { x: number; y: number; opacity: number; blur: number; scale: number }

function child(clip: TimelineClip, t: number, id: string): Pose {
    clip.seek(t);
    const row = clip.canvas.children.find((c) => c.id === "row")!;
    const node = row.children.find((c) => c.id === id) as unknown as Pose;
    return { x: node.x, y: node.y, opacity: node.opacity, blur: node.blur, scale: node.scale };
}

describe("staggerChildrenIn", () => {
    it("holds every child away from the start, then brings each back in its own window", () => {
        const clip = built("horizontal", { type: "staggerChildrenIn", at: 1, duration: 1.5, easing: linear, args: { spread: 1, y: -0.5, opacity: 0, blur: 6 } } as never);
        const away = { x: 0, y: -20, opacity: 0, blur: 6, scale: 1 };
        expect(child(clip, 0.5, "c0")).toEqual(away);
        expect(child(clip, 0.5, "c2")).toEqual(away);
        const mid = child(clip, 1.25, "c0");
        expect(mid.y).toBeCloseTo(-10);
        expect(mid.opacity).toBeCloseTo(0.5);
        expect(child(clip, 1.25, "c1")).toEqual(away);
        expect(child(clip, 3, "c2")).toEqual({ x: 0, y: 0, opacity: 1, blur: 0, scale: 1 });
    });
});

describe("staggerChildrenOut", () => {
    it("leaves children at rest until their window, last to first", () => {
        const clip = built("vertical", { type: "staggerChildrenOut", at: 0, duration: 1.5, easing: linear, args: { order: "last", spread: 1, x: 1, opacity: 0, blur: 0 } } as never);
        expect(child(clip, 0.25, "c0").opacity).toBe(1);
        expect(child(clip, 0.25, "c2").x).toBeCloseTo(50);
        expect(child(clip, 1.5, "c0").x).toBe(100);
    });
});

describe("childStaggerRanks", () => {
    const views = (n: number, at: (i: number) => { x: number; y: number } = () => ({ x: 0, y: 0 })) =>
        Array.from({ length: n }, (_, i) => childView(new Rect(at(i))));

    it("reads a grid's cells", () => {
        const grid = { flow: "grid" as const, columns: 3 };
        expect(childStaggerRanks(grid, views(6), "columns")).toEqual([0, 2, 4, 1, 3, 5]);
        expect(childStaggerRanks(grid, views(6), "diagonal")).toEqual([0, 1, 2, 1, 2, 3]);
        expect(childStaggerRanks(grid, views(9), "centre")[4]).toBe(0);
    });

    it("reads where freeform children sit, paced like layer order", () => {
        const free = { flow: "freeform" as const, columns: 1 };
        const spots = [{ x: 200, y: 0 }, { x: -100, y: 50 }, { x: 50, y: -50 }];
        expect(childStaggerRanks(free, views(3, (i) => spots[i]), "leftToRight")).toEqual([2, 0, 1]);
        expect(childStaggerRanks(free, views(3, (i) => spots[i]), "topToBottom")).toEqual([1, 0, 2]);
    });
});

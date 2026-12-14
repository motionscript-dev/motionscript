import { describe, expect, it } from "vitest";
import type { Alignment } from "@/attributes/layout/alignment";
import type { Node2D } from "@/components/trees/2d/node2d";
import { TimelineClip } from "@/runtime/clip-snapshot.fixtures";
import { runtimeScope } from "@/runtime/document.fixtures";
import { Registry } from "../registry";
import type { CommandSpec, CompositionDocument } from "../types";

// A command row's `pivot` holds that point of the node still, as it does when the method is called directly. Each row
// starts at 0.5, so `at(0)` is the node before it.

type Point = "bottomCenter" | "topLeft";

function clipOf(command: CommandSpec): { at(t: number): Node2D } {
    const doc = {
        kind: "composition",
        nodes: [
            { id: "stage", type: "rect", parentId: null, layerOrder: 0, props: { width: 400, height: 400 } },
            { id: "card", type: "rect", parentId: "stage", layerOrder: 0, props: { width: 160, height: 160 } },
        ],
        commands: [command],
    } as CompositionDocument;
    const clip = new TimelineClip(doc, runtimeScope({ registry: new Registry() }));
    clip.build();
    const node = (clip.canvas as unknown as Node2D).children[0].children[0] as Node2D;
    return {
        at(t) {
            clip.attach(t);
            clip.timeline.syncPresence(t);
            clip.timeline.evaluateAt(t);
            clip.layout();
            return node;
        },
    };
}

const row = (type: string, args: Record<string, unknown>): CommandSpec =>
    ({ id: "c", type, targetId: "card", at: 0.5, duration: 1, args }) as CommandSpec;

function expectNear(a: { x: number; y: number }, b: { x: number; y: number }): void {
    expect(a.x).toBeCloseTo(b.x, 6);
    expect(a.y).toBeCloseTo(b.y, 6);
}

describe("a command row's pivot", () => {
    it.each<[string, Record<string, unknown>, Point]>([
        ["scaleTo", { scale: 1.4, pivot: "bottomCenter" }, "bottomCenter"],
        ["rotateTo", { rotation: 30, pivot: "topLeft" }, "topLeft"],
    ])("%s holds that point still", (type, args, point) => {
        const clip = clipOf(row(type, args));
        const before = { ...clip.at(0).global[point] };
        for (const t of [0.5, 1, 1.5, 0.75]) expectNear(clip.at(t).global[point], before);
        expect(clip.at(1.5).pivot as unknown).toEqual({ x: 0, y: 0 });
    });

    it("moveTo carries it forward as the transform origin", () => {
        const card = clipOf(row("moveTo", { x: 20, y: 10, pivot: "bottomRight" })).at(1.5);
        expect(card.transformOrigin as unknown).toEqual({ x: 1, y: -1 } satisfies Alignment);
        expect(card.pivot as unknown).toEqual({ x: 0, y: 0 });
    });

    it.each([
        ["scaleTo", { scale: 1.4 }],
        ["rotateTo", { rotation: 30 }],
        ["moveTo", { x: 20, y: 10 }],
    ])("%s without one leaves both origins alone", (type, args) => {
        const card = clipOf(row(type, args)).at(1.5);
        expect(card.transformOrigin).toBeUndefined();
        expect(card.pivot as unknown).toEqual({ x: 0, y: 0 });
    });
});

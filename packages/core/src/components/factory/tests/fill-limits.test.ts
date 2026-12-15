import { describe, expect, it } from "vitest";

import { fillOps, limitFill } from "@/attributes/shape/fill/registry";
import { Registry } from "@/document/registry";
import { component2d } from "@/components/factory/component2d";
import { component3d } from "@/components/factory/component3d";
import type { NodeOf } from "@/components/factory/api";
import { Types } from "@/components/factory/types";
import * as Paint3D from "@/components/modules/paint3d";

const Tint = component2d({
    key: "fillLimitsTint",
    state: {
        tint: Types.fill("#5DB9D4", { types: ["solid"], blend: false, opacity: false }),
        rule: Types.stroke(undefined, { types: ["solid", "linear-gradient"], blend: false }),
        free: Types.fill("red"),
    },
});
type Tint = NodeOf<typeof Tint>;
const tint = (props: Record<string, unknown> = {}) => new Tint.node(props as never) as unknown as Tint;

const gradient = { type: "linear-gradient" as const, colors: ["red", "blue"], stops: [0, 1] };

describe("limitFill", () => {
    const layers = fillOps.resolve([{ type: "solid", color: "red", blend: "multiply", opacity: 0.5 }, gradient]);

    it("keeps everything with no limits", () => {
        expect(limitFill(layers, {})).toBe(layers);
    });

    it("drops layers of another type, and blend and opacity where they are not drawn", () => {
        const kept = limitFill(layers, { types: ["solid"], blend: false, opacity: false });
        expect(kept).toHaveLength(1);
        expect(kept[0]).toMatchObject({ type: "solid" });
        expect(kept[0]).not.toHaveProperty("blend");
        expect(kept[0]).not.toHaveProperty("opacity");
        expect(layers[0]).toHaveProperty("blend", "multiply");
    });
});

describe("a fill entry's limits", () => {
    it("describe what the node draws, for a host", () => {
        const props = new Registry({ nodes: [Tint] }).describe("fillLimitsTint")!.properties!;
        expect(props.tint).toMatchObject({ kind: "fills", types: ["solid"], blend: false, opacity: false, default: "#5DB9D4" });
        expect(props.rule).toMatchObject({ kind: "strokes", types: ["solid", "linear-gradient"], blend: false });
        expect(props.free).not.toHaveProperty("types");
    });

    it("drop what it does not draw when a value resolves", () => {
        const node = tint({
            tint: [gradient, { type: "solid", color: "green", blend: "screen", opacity: 0.2 }],
            rule: { weight: 2, fill: [{ type: "image", src: "a.png" }, { type: "solid", color: "red", blend: "multiply" }] },
            free: [gradient],
        });
        expect(node.tint).toHaveLength(1);
        expect(node.tint[0]).toMatchObject({ type: "solid" });
        expect(node.tint[0]).not.toHaveProperty("blend");
        expect(node.tint[0]).not.toHaveProperty("opacity");
        expect(node.rule[0]!.fill).toHaveLength(1);
        expect(node.rule[0]!.fill[0]).not.toHaveProperty("blend");
        expect(node.free[0]).toMatchObject({ type: "linear-gradient" });
    });

    it("keeps its default when called without one", () => {
        expect(tint().rule).toEqual([]);
        expect(tint().tint[0]).toMatchObject({ type: "solid" });
    });
});

describe("3D paint", () => {
    const Lamp = component3d({ key: "fillLimitsLamp", state: { ...Paint3D.state } });

    it("declares Paint3D's limits: any surface, lines of one plain colour", () => {
        const props = new Registry({ nodes: [Lamp] }).describe("fillLimitsLamp")!.properties!;
        expect(props.fill).not.toHaveProperty("types");
        expect(props.stroke).toMatchObject({ kind: "strokes", types: ["solid"], blend: false });
    });
});

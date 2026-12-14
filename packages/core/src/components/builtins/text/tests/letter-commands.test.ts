import { describe, expect, it } from "vitest";

import type { ResolvedLetterPose } from "@/attributes/text/types";
import { Registry } from "@/document/registry";
import type { CommandSpec, CompositionDocument } from "@/document/types";
import { TimelineClip } from "@/runtime/clip-snapshot.fixtures";
import { runtimeScope } from "@/runtime/document.fixtures";

function built(props: Record<string, unknown>, commands: Omit<CommandSpec, "targetId">[]): TimelineClip {
    const doc = {
        kind: "composition",
        nodes: [{ id: "t", type: "text", parentId: null, layerOrder: 0, props: { fontFamily: "Inter", ...props } }],
        commands: commands.map((c) => ({ targetId: "t", ...c })),
    } as CompositionDocument;
    const clip = new TimelineClip(doc, runtimeScope({ registry: new Registry() }));
    clip.build();
    return clip;
}

/** The text's letter poses at `t`, at-rest entries as `null`. */
function letters(clip: TimelineClip, t: number): (ResolvedLetterPose | null)[] {
    clip.seek(t);
    const text = clip.canvas.children.find((c) => c.id === "t") as unknown as { properties: { letters: (ResolvedLetterPose | null)[] } };
    return text.properties.letters.map((p) => (p && (p.x || p.y || p.scale !== 1 || p.rotation || p.opacity !== 1 || p.blur) ? p : null));
}

const linear = { kind: "linear" };

describe("staggerIn", () => {
    it("holds every letter at the start pose from arrival, then settles them one after another", () => {
        const clip = built({ text: "ab c" }, [
            { id: "s", type: "staggerIn", at: 1, duration: 1, easing: linear, args: { by: "letters", spread: 1, y: -0.5, opacity: 0, blur: 0 } } as never,
        ]);
        const start = { x: 0, y: -0.5, scale: 1, rotation: 0, opacity: 0, blur: 0 };
        // Three letters (the space is skipped), each a third of the command.
        expect(letters(clip, 0.5)).toEqual([start, start, null, start]);
        const mid = letters(clip, 1 + 1 / 6);
        expect(mid[0]!.y).toBeCloseTo(-0.25);
        expect(mid[1]).toEqual(start);
        expect(letters(clip, 1.5)[1]!.opacity).toBeCloseTo(0.5);
        expect(letters(clip, 2.5)).toEqual([null, null, null, null]);
    });

    it("moves a word's letters together", () => {
        const clip = built({ text: "ab cd" }, [
            { id: "s", type: "staggerIn", at: 0, duration: 1, easing: linear, args: { by: "words", spread: 1, y: 0, opacity: 0, blur: 0 } } as never,
        ]);
        const at = letters(clip, 0.25);
        expect(at[0]!.opacity).toBeCloseTo(0.5);
        expect(at[1]!.opacity).toBeCloseTo(0.5);
        expect(at[3]!.opacity).toBe(0);
    });

    it("is an entrance, and staggerOut is not", () => {
        const commands = new Registry().node("text")!.commands;
        expect(commands.get("staggerIn")?.entrance).toBe(true);
        expect(commands.get("staggerOut")?.entrance).toBeUndefined();
    });
});

describe("staggerOut", () => {
    it("leaves from where the letters are for the args' pose, last to first", () => {
        const clip = built({ text: "abc" }, [
            { id: "s", type: "staggerOut", at: 0, duration: 1, easing: linear, args: { order: "last", spread: 1, y: 1, opacity: 0, blur: 0 } } as never,
        ]);
        const at = letters(clip, 1 / 6);
        expect(at[0]).toBeNull();
        expect(at[2]!.y).toBeCloseTo(0.5);
        expect(letters(clip, 1).every((p) => p?.opacity === 0 && p.y === 1)).toBe(true);
    });
});

describe("animateLetters", () => {
    it("tweens the letters its ranges cover and leaves the rest", () => {
        const clip = built({ text: "abcd" }, [
            { id: "a", type: "animateLetters", at: 0, duration: 1, easing: linear, args: { ranges: [{ start: 1, end: 3 }], rotation: 20 } } as never,
        ]);
        const at = letters(clip, 0.5);
        expect(at[0]).toBeNull();
        expect(at[1]!.rotation).toBeCloseTo(10);
        expect(at[2]!.rotation).toBeCloseTo(10);
        expect(at[3]).toBeNull();
    });
});

import { describe, expect, it } from "vitest";

import { letterOps } from "@/attributes/text/letters";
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
    return text.properties.letters.map((p) => (letterOps.isRest(p) ? null : p));
}

const linear = { kind: "linear" };

describe("staggerIn", () => {
    it("holds every letter at the start pose from arrival, then settles them one after another", () => {
        const clip = built({ text: "ab c" }, [
            { id: "s", type: "staggerIn", at: 1, duration: 1, easing: linear, args: { by: "letters", spread: 1, y: -0.5, opacity: 0, blur: 0 } } as never,
        ]);
        const start = letterOps.pose({ y: -0.5, opacity: 0 });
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

describe("stretch and slant", () => {
    it("animateLetters stretches and slants the letters it covers", () => {
        const clip = built({ text: "ab" }, [
            { id: "a", type: "animateLetters", at: 0, duration: 1, easing: linear, args: { ranges: [{ start: 0, end: 1 }], scaleX: 1.5, skewX: 20 } } as never,
        ]);
        const end = letters(clip, 1)[0]!;
        expect([end.scaleX, end.skewX]).toEqual([1.5, 20]);
        expect(letters(clip, 0.5)[0]!.skewX).toBeCloseTo(10);
        expect(letters(clip, 1)[1]).toBeNull();
    });

    it("animateLetters tilts the letters it covers in depth", () => {
        const clip = built({ text: "ab" }, [
            { id: "a", type: "animateLetters", at: 0, duration: 1, easing: linear, args: { ranges: [{ start: 1, end: 2 }], rotationX: 40, rotationY: -90 } } as never,
        ]);
        expect(letters(clip, 0)[1]).toBeNull();
        const half = letters(clip, 0.5)[1]!;
        expect([half.rotationX, half.rotationY]).toEqual([20, -45]);
    });
});

describe("change", () => {
    it("retypes the text into the new text", () => {
        const clip = built({ text: "Hello world" }, [
            { id: "c", type: "change", at: 0, duration: 1, easing: linear, args: { text: "Hello there" } } as never,
        ]);
        const text = (t: number) => {
            clip.seek(t);
            return (clip.canvas.children.find((c) => c.id === "t") as unknown as { properties: { text: string } }).properties.text;
        };
        expect(text(0)).toBe("Hello world");
        expect(text(0.25)).toBe("Hello wor");
        expect(text(2)).toBe("Hello there");
    });
});

describe("change, fading", () => {
    const at = (clip: TimelineClip, t: number) => {
        clip.seek(t);
        const node = clip.canvas.children.find((c) => c.id === "t") as unknown as { properties: { text: string; letters: (ResolvedLetterPose | null)[] } };
        return { text: node.properties.text, faded: node.properties.letters.map((p) => (p ? Math.round(p.opacity * 100) / 100 : 1)) };
    };

    it("fades the part that differs out, swaps the text, then fades the new part in", () => {
        const clip = built({ text: "Hello world" }, [
            { id: "c", type: "change", at: 0, duration: 1, easing: linear, args: { text: "Hello there", mode: "fade" } } as never,
        ]);
        expect(at(clip, 0.25)).toEqual({ text: "Hello world", faded: [1, 1, 1, 1, 1, 1, 0.5, 0.5, 0.5, 0.5, 0.5] });
        expect(at(clip, 0.75)).toEqual({ text: "Hello there", faded: [1, 1, 1, 1, 1, 1, 0.5, 0.5, 0.5, 0.5, 0.5] });
        expect(at(clip, 2)).toEqual({ text: "Hello there", faded: [] });
    });

    it("keeps a shared ending in place", () => {
        const clip = built({ text: "big cat" }, [
            { id: "c", type: "change", at: 0, duration: 1, easing: linear, args: { text: "small cat", mode: "fade" } } as never,
        ]);
        expect(at(clip, 0.75).faded).toEqual([0.5, 0.5, 0.5, 0.5, 0.5, 1, 1, 1, 1]);
    });
});

describe("animateLetters style", () => {
    const runsAt = (clip: TimelineClip, t: number) => {
        clip.seek(t);
        return (clip.canvas.children.find((c) => c.id === "t") as unknown as { properties: { runs: Record<string, unknown>[] } }).properties.runs;
    };

    it("tweens the picked letters into the style as a run over them", () => {
        const clip = built({ text: "abcd", fontSize: 40 }, [
            { id: "a", type: "animateLetters", at: 0, duration: 1, easing: linear, args: { ranges: [{ start: 1, end: 3 }], style: { fontSize: 80, fontWeight: 900 } } } as never,
        ]);
        expect(runsAt(clip, 0)).toEqual([]);
        expect(runsAt(clip, 0.5)).toEqual([{ start: 1, end: 3, fontSize: 60, fontWeight: 650 }]);
        expect(runsAt(clip, 2)).toEqual([{ start: 1, end: 3, fontSize: 80, fontWeight: 900 }]);
    });

    it("blends a fill from the text's own", () => {
        const clip = built({ text: "ab", fill: "#000000" }, [
            { id: "a", type: "animateLetters", at: 0, duration: 1, easing: linear, args: { ranges: [{ start: 0, end: 1 }], style: { fill: "#ff0000" } } } as never,
        ]);
        const mid = runsAt(clip, 0.5)[0] as { fill: { color: number[] }[] };
        expect(mid.fill[0].color[0]).toBeGreaterThan(0.2);
        expect(mid.fill[0].color[0]).toBeLessThan(0.9);
    });

    it("grows a shadow under the picked letters", () => {
        const clip = built({ text: "ab" }, [
            { id: "a", type: "animateLetters", at: 0, duration: 1, easing: linear, args: { ranges: [{ start: 1, end: 2 }], style: { shadow: { fill: "#000000", blur: 8 } } } } as never,
        ]);
        expect(runsAt(clip, 0.5)).toMatchObject([{ start: 1, end: 2, shadow: [{ blur: 4 }] }]);
        expect(runsAt(clip, 2)).toMatchObject([{ start: 1, end: 2, shadow: [{ blur: 8 }] }]);
    });

    it("leaves the runs alone with no style", () => {
        const clip = built({ text: "ab", runs: [{ start: 0, end: 1, fontWeight: 700 }] }, [
            { id: "a", type: "animateLetters", at: 0, duration: 1, easing: linear, args: { ranges: [{ start: 0, end: 1 }], y: 0.5, style: {} } } as never,
        ]);
        expect(runsAt(clip, 0.5)).toEqual([{ start: 0, end: 1, fontWeight: 700 }]);
    });
});

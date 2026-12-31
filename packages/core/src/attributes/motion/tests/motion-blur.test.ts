import { describe, expect, it } from "vitest";
import { inheritMotionBlur, lerpMotionBlur, resolveMotionBlur } from "@/attributes/motion/motion-blur";

describe("motionBlur", () => {
    it("is degrees, or degrees with where they go", () => {
        expect(resolveMotionBlur(180)).toEqual({ amount: 180, x: 1, y: 1, phase: 0, inherits: 0 });
        expect(resolveMotionBlur({ amount: 300, y: 0, alignment: "behind" })).toEqual({ amount: 300, x: 1, y: 0, phase: -1, inherits: 0 });
    });

    it("stays within what can be drawn", () => {
        expect(resolveMotionBlur(9000)!.amount).toBe(720);
        expect(resolveMotionBlur(-20)!.amount).toBe(0);
        expect(resolveMotionBlur(NaN)!.amount).toBe(0);
        expect(resolveMotionBlur({ amount: 90, x: 4 })!.x).toBe(1);
    });

    it("is its parent's until it has its own, 0 included", () => {
        const scene = resolveMotionBlur(180)!;
        expect(inheritMotionBlur(resolveMotionBlur(undefined), scene)).toBe(scene);
        expect(inheritMotionBlur(resolveMotionBlur(0), scene)!.amount).toBe(0);
        expect(inheritMotionBlur(undefined, null)).toBeNull();
    });

    it("tweens, from what it has of its parent too", () => {
        expect(lerpMotionBlur(resolveMotionBlur(0), resolveMotionBlur(360), 0.25)!.amount).toBe(90);
        const half = lerpMotionBlur(undefined, resolveMotionBlur(360), 0.5);
        expect(inheritMotionBlur(half, resolveMotionBlur(180)!)!.amount).toBe(270);
        expect(inheritMotionBlur(half, null)!.amount).toBe(180);
    });
});

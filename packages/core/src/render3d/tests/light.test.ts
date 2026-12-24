import { describe, expect, it } from "vitest";

import { fieldOfView3D, lensOf3D } from "@/render3d/camera";
import { fitLight3D, kelvin3D, LIGHT_DEFAULTS, LIGHT_TYPES, lightColor3D, lightIssues3D } from "@/render3d/light";
import { fogLengths3D } from "@/render3d/scene-settings";

const bright = ([r, g, b]: readonly number[]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

describe("a light's colour", () => {
    it("is white at 6500 kelvin, warm below and blue above, and always as bright", () => {
        for (const v of kelvin3D(6500)) expect(v).toBeCloseTo(1, 6);
        const ratio = (k: number) => kelvin3D(k)[0] / kelvin3D(k)[2];
        const all = [1700, 2700, 3200, 4000, 5600, 6500, 9000, 12000].map(ratio);
        expect(all.slice(1).every((r, i) => r < all[i])).toBe(true);
        for (const k of [2700, 3200, 5600, 9000]) expect(bright(kelvin3D(k)), `${k}`).toBeCloseTo(1, 6);
        // From a black body's published chromaticities: (0.4234, 0.3990) at 3200 K over (0.3135, 0.3237) at 6500 K.
        const [r, g, b] = kelvin3D(3200);
        expect([r / g, b / g]).toEqual([expect.closeTo(1.83, 1), expect.closeTo(0.358, 2)]);
    });

    it("is its colour seen in its temperature", () => {
        expect(lightColor3D([1, 1, 1, 1])).toEqual([1, 1, 1]);
        const warm = kelvin3D(3200);
        expect(lightColor3D([1, 0, 1, 1], 3200)).toEqual([warm[0], 0, warm[2]]);
    });
});

describe("what is wrong with a light", () => {
    it("is nothing for each kind as it starts", () => {
        for (const type of LIGHT_TYPES) expect(lightIssues3D(LIGHT_DEFAULTS[type]), type).toEqual([]);
        expect(lightIssues3D({ type: "sun", temperature: 5600, size: undefined })).toEqual([]);
    });

    it("names what each kind of engine 1 is now", () => {
        const now = { directional: "sun", hemisphere: "sky", point: "lamp", area: "softBox" };
        for (const [old, type] of Object.entries(now)) {
            expect(lightIssues3D({ type: old, intensity: 2 }), old).toEqual([expect.stringContaining(`A light of type "${old}" is a \`${type}\` now`)]);
        }
        expect(lightIssues3D({ type: "laser" })).toEqual(['There is no light of type "laser". It can be ambient, sun, sky, lamp, spot, softBox.']);
        expect(lightIssues3D("sun")).toHaveLength(1);
        // Read off the prototype, it would be a function.
        expect(lightIssues3D({ type: "constructor" })).toEqual([expect.stringContaining("There is no light of type")]);
    });

    it("says what a field that is gone, or is another light's, is now", () => {
        const said = (light: object) => lightIssues3D(light).join();
        expect(said({ type: "spot", decay: 0 })).toMatch(/no `decay` \(light falls off with the square of the distance/);
        expect(said({ type: "lamp", params: {} })).toMatch(/no `params` \(nothing ever read it\)/);
        expect(said({ type: "sun", position: [1, 2, 3] })).toMatch(/no `position` \(it is aimed with `orbit` and `elevation`\)/);
        expect(said({ type: "sky", temperature: 5000 })).toMatch(/no `temperature`/);
        expect(said({ type: "softBox", shadow: true })).toMatch(/no `shadow`/);
        expect(said({ type: "sun", shadow: { softness: 1 } })).toMatch(/true or false, not options/);
    });
});

describe("a value of a light", () => {
    it("says what it should be, and what it stays", () => {
        const said = (light: object) => lightIssues3D(light).join();
        expect(said({ type: "sun", intensity: "1" })).toBe('A `sun` light\'s `intensity` is a number, 0 or more, not "1". It stays 1.');
        expect(said({ type: "sun", intensity: NaN })).toMatch(/not NaN\. It stays 1/);
        expect(said({ type: "sun", temperature: "warm" })).toMatch(/in kelvin.*not "warm"\. It is left out/);
        for (const wrong of [
            { type: "sun", intensity: -1 }, { type: "sun", color: "notacolor" }, { type: "sun", temperature: 0 }, { type: "sun", size: -5 }, { type: "sun", elevation: "high" }, { type: "sun", shadow: "soft" },
            { type: "lamp", position: "above" }, { type: "lamp", position: [1, 2] }, { type: "lamp", distance: -1 },
            { type: "spot", angle: 0 }, { type: "spot", angle: 170 }, { type: "spot", penumbra: 5 }, { type: "softBox", width: 0 }, { type: "softBox", height: -3 }, { type: "sky", ground: 7 },
        ]) expect(lightIssues3D(wrong), JSON.stringify(wrong)).toHaveLength(1);
        for (const same of [{ type: "spot", target: [3, 5, 3] }, { type: "softBox", position: { x: 0, y: 0, z: 0 } }]) expect(said(same)).toMatch(/are one point.*shines nowhere/);
        for (const right of [{ type: "sun", color: "rgb(255 0 0)", intensity: 0 }, { type: "lamp", position: { x: 1, y: 2, z: 3 }, intensity: null }]) expect(lightIssues3D(right)).toEqual([]);
        const computed = (v: unknown) => typeof v === "string" && v.startsWith("=");
        expect(lightIssues3D({ type: "spot", intensity: "=2", position: [0, "=1", 0] }, computed)).toEqual([]);
    });

    it("is its default where it is wrong", () => {
        expect(fitLight3D({ type: "sun", intensity: "1", color: "red", size: NaN } as never)).toEqual({ type: "sun", color: "red" });
    });
});

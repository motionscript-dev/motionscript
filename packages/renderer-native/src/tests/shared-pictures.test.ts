import { describe, expect, it } from "vitest";
import { Graphics2D, Graphics3D, Mat, type Scene3D } from "@motionscript/core";
import { adapter, lab, most, SIZE, type Loaded } from "./lab.js";

/** A picture that 3D has let go of the original of, read by something else after. */

const photo: Loaded = {
    bitmap: { width: 64, height: 64, data: Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => { const p = i >> 2, x = p % 64, y = p >> 6; return [x * 4, y * 4, (x * y) & 255, 255][i % 4]!; }) },
    bytes: new Uint8Array(0), width: 64, height: 64,
};
type Lab = ReturnType<typeof lab>;
const colour = (one: Lab): Scene3D => one.front(new Graphics3D().plane({ width: 2, height: 2, material: Mat.lit({ lighting: { type: "unlit" }, maps: { color: "photo.png" } }) }));
const measured = (one: Lab): Scene3D => one.front(new Graphics3D().plane({ width: 2, height: 2, material: Mat.lit({ lighting: { type: "unlit" }, maps: { color: { src: "photo.png", colorSpace: "linear" } } }) }));
const poster = () => new Graphics2D().rect({ width: SIZE, height: SIZE }).fill({ type: "image", src: "photo.png" });

describe.skipIf(!adapter)("a picture in 3D", () => {
    const fresh = () => { const one = lab(); one.images.set("photo.png", photo); return one; };
    const alone = async (draw: (one: Lab) => Promise<Uint8Array>) => { const one = fresh(); const px = await draw(one); one.free(); return px; };

    it("is the same in 2D, or read as numbers, after it as without it", { timeout: 60_000 }, async () => {
        const flat = await alone((one) => one.flat(poster())), numbers = await alone((one) => one.draw(measured(one))), lit = await alone((one) => one.draw(colour(one)));
        expect(most(flat, new Uint8Array(flat.length))).toBeGreaterThan(200);
        expect(most(lit, numbers)).toBeGreaterThan(20);
        const one = fresh();
        expect(most(await one.draw(colour(one)), lit)).toBe(0);
        expect(most(await one.flat(poster()), flat)).toBe(0);
        expect(most(await one.draw(colour(one)), lit)).toBe(0);
        expect(most(await one.draw(measured(one)), numbers)).toBe(0);
        expect(most(await one.flat(poster()), flat)).toBe(0);
        one.free();
    });
});

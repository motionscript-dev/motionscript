import { Graphics2D, Graphics3D, type Material3D } from "@motionscript/core";
import { describe, expect, it } from "vitest";
import { adapter, lab } from "./lab.js";

/** A shader material given its settings where its source goes. */
const wrong = { type: "shader", maps: {} } as unknown as Material3D;

describe.skipIf(!adapter)("what a 3D scene got wrong", () => {
    it("is no longer said once the frame has no such scene", { timeout: 60_000 }, async () => {
        const one = lab();
        await one.draw(one.front(new Graphics3D().sphere({ radius: 1, material: wrong })));
        expect(one.issues().length).toBeGreaterThan(0);
        await one.flat(new Graphics2D().rect({ width: 10, height: 10 }).fill("#ffffff"));
        expect(one.issues()).toEqual([]);
        one.free();
    });
});

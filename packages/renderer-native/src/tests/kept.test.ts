import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Graphics3D, Mat } from "@motionscript/core";
import { afterAll, describe, expect, it } from "vitest";
import { NativeRenderer } from "../index.js";
import { adapter, lab } from "./lab.js";

const vulkan = () => { const r = NativeRenderer.create(1, 1); const is = r.adapter_info().includes("(Vulkan)"); r.free(); NativeRenderer.releaseDevice(); return is; };

// Nothing else hands out what it compiled.
describe.skipIf(!adapter || !vulkan())("what a run compiled", () => {
    const folder = mkdtempSync(join(tmpdir(), "ms-pipelines-"));
    afterAll(() => {
        delete process.env.MS_PIPELINES;
        rmSync(folder, { recursive: true });
    });
    /** A frame of a device of its own, as a process draws its first; the same each time, unless `tint` is other. */
    const run = async (tint = 0.5) => {
        const one = lab();
        const material = Mat.shader(`fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = vec3f(${tint}, 0.25, 0.1); return s; }`);
        const px = await one.draw(one.front(new Graphics3D().sphere({ radius: 0.8, material })).light({ type: "sun", orbit: 40, elevation: 30, intensity: 2 }).shadows());
        expect(one.issues()).toEqual([]);
        one.free();
        NativeRenderer.releaseDevice();
        return Buffer.from(px);
    };
    const files = () => readdirSync(folder).flatMap((driver) => readdirSync(join(folder, driver)).map((file) => join(folder, driver, file)));

    it("is there for the next, which draws the same with it, without it and with what is left of it", async () => {
        const bare = await run();
        process.env.MS_PIPELINES = folder;
        expect((await run()).equals(bare)).toBe(true);
        const kept = files();
        expect(kept.length).toBeGreaterThan(5);
        expect((await run()).equals(bare)).toBe(true);
        expect(files()).toEqual(kept);
        kept.forEach((file, i) => writeFileSync(file, new Uint8Array(i % 2 ? 0 : 100)));
        expect((await run()).equals(bare)).toBe(true);
    }, 120_000);

    it("is not what a changed shader is drawn with", async () => {
        process.env.MS_PIPELINES = folder;
        const had = await run(), before = files().length;
        const other = await run(0.1);
        expect(files().length).toBeGreaterThan(before);
        delete process.env.MS_PIPELINES;
        expect(other.equals(had)).toBe(false);
        expect((await run(0.1)).equals(other)).toBe(true);
    }, 120_000);
});

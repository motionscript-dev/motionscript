import { describe, expect, it } from "vitest";

import { TextureTable } from "../textures";

describe("a texture no material reads any more", () => {
    /** The ids gone after each of `frames` frames that read the next of `pictures`. */
    const read = (frames: number, picture: (i: number) => { width: number; height: number; data: Uint8Array } | string) => {
        const table = new TextureTable();
        let most = 0;
        for (let i = 0; i < frames; i++) {
            table.begin();
            table.id(picture(i), "data");
            table.end();
            most = Math.max(most, table.all.size);
        }
        return most;
    };

    it("is kept while all of them are small, and for so long", () => {
        expect(read(300, () => ({ width: 8, height: 8, data: new Uint8Array(256) }))).toBe(120);
    });

    it("is let go of past 64 MiB of them, an image never sooner", () => {
        const data = new Uint8Array(0);
        expect(read(60, () => ({ width: 1024, height: 1024, data }))).toBeLessThanOrEqual(13);
        expect(read(60, (i) => `${i}.png`)).toBe(60);
    });
});

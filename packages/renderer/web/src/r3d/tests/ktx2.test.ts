import { describe, expect, it } from "vitest";

import { decodeRaster } from "../../engine/images";
import type { Pixels } from "../glb-pictures";
import { unpackKtx2 } from "../ktx2";
import { ktx2Of } from "./ktx2.fixtures";

const RED = [255, 0, 0, 255], GREEN = [0, 255, 0, 255], BLUE = [0, 0, 255, 128], WHITE = [255, 255, 255, 255];
const at = (p: { width: number; data: Uint8Array }, x: number, y: number) => [...p.data.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)];

describe("a KTX2 picture", () => {
    it("is unpacked with its first row at the top, alpha as it is", async () => {
        const p = await unpackKtx2(ktx2Of(2, [RED, GREEN, BLUE, WHITE]), 4096);
        expect([p.width, p.height, p.data.length]).toEqual([8, 8, 256]);
        expect([at(p, 1, 1), at(p, 6, 1), at(p, 1, 6), at(p, 6, 6)]).toEqual([RED, GREEN, BLUE, WHITE]);
    });
    it("gives the largest level that fits", async () => {
        const file = ktx2Of(2, [RED, GREEN, BLUE, WHITE], [GREEN, BLUE]);
        const p = await unpackKtx2(file, 4);
        expect([p.width, p.height, at(p, 0, 0)]).toEqual([4, 4, GREEN]);
        await expect(unpackKtx2(ktx2Of(2, [RED, GREEN, BLUE, WHITE]), 4)).rejects.toThrow("8 × 8 px is over the 4 px");
    });
    it("says what it can't read", async () => {
        await expect(unpackKtx2(new Uint8Array(200), 4096)).rejects.toThrow("Basis Universal");
    });
});

describe("decoding a picture", () => {
    const host = { raster: () => Promise.resolve({ width: 1, height: 1, data: new Uint8Array(4) }), vector: () => Promise.reject(new Error("no")), close() {} };
    it("takes KTX2 for what it is by its first bytes, and premultiplies it", async () => {
        const p = (await decodeRaster(host, new Blob([ktx2Of(1, [BLUE]) as BlobPart]), 4096)) as Pixels;
        expect([p.width, at(p, 0, 0)]).toEqual([4, [0, 0, 128, 128]]);
    });
    it("leaves the rest to the host", async () => {
        expect((await decodeRaster(host, new Blob(["GIF89a"]), 4096)).width).toBe(1);
    });
});

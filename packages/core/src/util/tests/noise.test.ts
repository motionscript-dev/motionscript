import { describe, expect, it } from "vitest";

import { fbm, fbm3, noise, noise3 } from "@/util/noise";

/**
 * What a shader's `noise`, `fbm`, `noise3` and `fbm3` gave for these points on an NVIDIA and an AMD card and a software
 * one. The e2e scene `noise-agrees` compares the two sides on whatever draws it; this holds the code's side without a GPU.
 */
const FROM_SHADERS: [number, number, number, number, number, number, number][] = [
    [0.5, 0.25, 0.75, 0.46093649, 0.49179968, 0.69057131, 0.60964638],
    [-3.7, 12.2, 5.1, 0.43260646, 0.45456901, 0.77037102, 0.668024],
    [812.4, -96.3, 40.6, 0.38860738, 0.54703856, 0.26387089, 0.45009238],
    [-15000.3, 9000.8, 123.4, 0.5183028, 0.53095883, 0.26465553, 0.37923938],
];

describe("noise in code", () => {
    it.each(FROM_SHADERS)("is the shader's at %d, %d, %d", (x, y, z, n, f, n3, f3) => {
        expect(noise(x, y)).toBeCloseTo(n, 6);
        expect(fbm(x, y)).toBeCloseTo(f, 6);
        expect(noise3(x, y, z)).toBeCloseTo(n3, 6);
        expect(fbm3(x, y, z)).toBeCloseTo(f3, 6);
    });

    it("is smooth over the edge of a cell, below zero too", () => {
        for (const at of [-4, -1, 0, 1, 7]) {
            expect(Math.abs(noise(at - 1e-4, 0.3) - noise(at + 1e-4, 0.3))).toBeLessThan(1e-3);
            expect(Math.abs(noise3(0.3, at - 1e-4, 0.6) - noise3(0.3, at + 1e-4, 0.6))).toBeLessThan(1e-3);
        }
    });

    it("stays within 0 and 1 and varies about a half", () => {
        for (const one of [noise, fbm, (x: number, y: number) => noise3(x, y, 0.4), (x: number, y: number) => fbm3(x, y, 0.4)]) {
            const all = Array.from({ length: 4000 }, (_, i) => one(i * 0.371 - 700, i * 0.193));
            expect(Math.min(...all)).toBeGreaterThanOrEqual(0);
            expect(Math.max(...all)).toBeLessThan(1);
            expect(all.reduce((a, b) => a + b) / all.length).toBeGreaterThan(0.45);
            expect(all.reduce((a, b) => a + b) / all.length).toBeLessThan(0.55);
        }
    });
});

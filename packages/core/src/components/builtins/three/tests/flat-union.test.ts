import { describe, expect, it } from 'vitest';
import { flatUnion, type FlatMesh } from '@/components/builtins/three/flat-union';

/** How many triangles cover a point. */
function covers({ xy, index }: FlatMesh, x: number, y: number): number {
    let count = 0;
    for (let i = 0; i < index.length; i += 3) {
        const side = [0, 1, 2].map((k) => {
            const a = index[i + k] * 2, b = index[i + ((k + 1) % 3)] * 2;
            return (xy[b] - xy[a]) * (y - xy[a + 1]) - (xy[b + 1] - xy[a + 1]) * (x - xy[a]);
        });
        if (side.every((s) => s > 0) || side.every((s) => s < 0)) count++;
    }
    return count;
}

/** The same numbers every run. */
function numbers(seed: number): () => number {
    let s = seed;
    return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const square = (x: number, y: number, size: number): number[] => [x, y, x + size, y, x + size, y + size, x, y + size];

describe('flatUnion', () => {
    it('leaves a lone triangle its area, whichever way it winds', () => {
        for (const index of [[0, 1, 2], [0, 2, 1]]) {
            const out = flatUnion({ xy: [0, 0, 4, 1, 1, 5], index });
            expect(covers(out, 1.5, 2)).toBe(1);
            expect(covers(out, 4, 4)).toBe(0);
        }
    });

    it('covers random heaps of triangles exactly once, and nothing else', () => {
        for (let seed = 1; seed <= 40; seed++) {
            const next = numbers(seed);
            const n = 4 + (seed % 20);
            const mesh = { xy: Array.from({ length: n * 6 }, () => next() * 20), index: Array.from({ length: n * 3 }, (_, i) => i) };
            const out = flatUnion(mesh);
            for (let i = 0; i < 300; i++) {
                const x = next() * 20, y = next() * 20;
                expect(covers(out, x, y), `seed ${seed} at ${x}, ${y}`).toBe(covers(mesh, x, y) > 0 ? 1 : 0);
            }
        }
    });

    it('keeps holes, and joins level and doubled edges', () => {
        const xy = [...square(0, 0, 3), ...square(3, 0, 3), ...square(0, 0, 3), ...square(1, 1, 3)];
        const index = [0, 1, 2, 3].flatMap((k) => [0, 1, 2, 0, 2, 3].map((i) => k * 4 + i));
        const out = flatUnion({ xy, index });
        expect(covers(out, 2.9, 0.4)).toBe(1);
        expect(covers(out, 3.1, 0.5)).toBe(1);
        expect(covers(out, 2, 3.7)).toBe(1);
        expect(covers(out, 5, 3.5)).toBe(0);
    });

    it('leaves no corner inside another triangle\'s side', () => {
        const next = numbers(7);
        const out = flatUnion({ xy: Array.from({ length: 60 }, () => next() * 20), index: Array.from({ length: 30 }, (_, i) => i) });
        const sides = new Map<string, number>();
        for (let i = 0; i < out.index.length; i += 3) {
            for (let k = 0; k < 3; k++) {
                const a = out.index[i + k], b = out.index[i + ((k + 1) % 3)];
                const key = a < b ? `${a} ${b}` : `${b} ${a}`;
                sides.set(key, (sides.get(key) ?? 0) + 1);
            }
        }
        for (const [key, uses] of sides) {
            expect(uses).toBeLessThanOrEqual(2);
            if (uses === 2) continue;
            // A side of one triangle is on the outline: just past its middle there is ink on one hand only.
            const [a, b] = key.split(' ').map(Number);
            const [ax, ay, bx, by] = [out.xy[a * 2], out.xy[a * 2 + 1], out.xy[b * 2], out.xy[b * 2 + 1]];
            const l = Math.hypot(bx - ax, by - ay);
            if (l < 0.01) continue;
            const nx = (-(by - ay) / l) * 1e-6, ny = ((bx - ax) / l) * 1e-6, mx = (ax + bx) / 2, my = (ay + by) / 2;
            expect(covers(out, mx + nx, my + ny) + covers(out, mx - nx, my - ny)).toBe(1);
        }
    });

    it('is empty for nothing and for triangles with no area', () => {
        expect(flatUnion({ xy: [], index: [] }).index).toEqual([]);
        expect(flatUnion({ xy: [0, 0, 1, 1, 2, 2], index: [0, 1, 2] }).index).toEqual([]);
    });
});

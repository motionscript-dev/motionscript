import type { BufferGeometry3D } from '@/render3d/geometry';

/** How many triangles cover a point of a flat mesh, facing +z and facing -z. */
export function sketchStrokePoint({ position, index }: BufferGeometry3D, x: number, y: number): { front: number; back: number } {
    const p = position as ArrayLike<number>, at = index as ArrayLike<number>;
    const count = { front: 0, back: 0 };
    for (let i = 0; i < at.length; i += 3) {
        const side = [0, 1, 2].map((k) => {
            const a = at[i + k] * 3, b = at[i + ((k + 1) % 3)] * 3;
            return (p[b] - p[a]) * (y - p[a + 1]) - (p[b + 1] - p[a + 1]) * (x - p[a]);
        });
        if (side.every((s) => s > 0)) count.front++;
        else if (side.every((s) => s < 0)) count.back++;
    }
    return count;
}

import type { DataTexture3D } from '@motionscript/sdk';

/** Small pictures made in code, so that a material scene shows a map's every channel and which way up it lies. */

const SIZE = 32;
type Texel = readonly [number, number, number] | readonly [number, number, number, number];

/** Texel by texel from the bottom left, `u` and `v` from 0 to 1. */
function picture(of: (u: number, v: number) => Texel, more: Partial<DataTexture3D> = {}): DataTexture3D {
    const data = Array.from({ length: SIZE * SIZE }, (_, i) => {
        const [r, g, b, a = 1] = of(((i % SIZE) + 0.5) / SIZE, (Math.floor(i / SIZE) + 0.5) / SIZE);
        return [r, g, b, a].map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255));
    });
    return { width: SIZE, height: SIZE, wrapS: 'repeat', wrapT: 'repeat', data: data.flat(), ...more };
}

const grey = (of: (u: number, v: number) => number) => picture((u, v) => [of(u, v), of(u, v), of(u, v)]);
const inside = (u: number, v: number, r: number) => Math.hypot(u - 0.5, v - 0.5) < r;

/** An `F`, which is unlike itself however it is turned or mirrored. */
export const LETTER = picture((u, v) => {
    const on = u > 0.25 && u < 0.75 && v > 0.12 && v < 0.88 && (u < 0.4 || v > 0.74 || (v > 0.46 && v < 0.6 && u < 0.62));
    return on ? [0.75, 0.12, 0.1] : [0.92, 0.88, 0.78];
}, { colorSpace: 'srgb' });
/** A dome in each tile, green up. */
export const DOMES = picture((u, v) => {
    const x = (u - 0.5) / 0.42, y = (v - 0.5) / 0.42, r = Math.hypot(x, y);
    const [nx, ny] = r < 1 ? [x * 0.85, y * 0.85] : [0, 0];
    return [0.5 + nx / 2, 0.5 + ny / 2, 0.5 + Math.sqrt(1 - nx * nx - ny * ny) / 2];
});
/** Dark gaps, matt squares among glossy ones, and metal in every other column. */
export const ORM = picture((u, v) => {
    const edge = Math.min(u % 0.5, 0.5 - (u % 0.5), v % 0.5, 0.5 - (v % 0.5)) < 0.05;
    return [edge ? 0.15 : 1, (u < 0.5) === (v < 0.5) ? 0.12 : 0.85, u < 0.5 ? 1 : 0];
});
export const OCCLUSION = grey((u, v) => (inside(u, v, 0.36) ? 1 : 0.1));
export const ROUGHNESS = grey((u) => (u < 0.5 ? 0.08 : 0.9));
export const METALNESS = grey((_, v) => (v < 0.5 ? 1 : 0));
export const HOLES = grey((u, v) => (inside(u, v, 0.3) ? 0 : 1));
export const GLOW = picture((u, v) => (inside(u, v, 0.28) ? [0.2, 0.9, 1] : [0, 0, 0]), { colorSpace: 'srgb' });
export const HILL = grey((u, v) => 0.5 + 0.5 * Math.cos(2 * Math.PI * u) * Math.cos(2 * Math.PI * v));
export const BANDS = picture((u) => (u < 0.35 ? [0.12, 0.12, 0.12] : u < 0.6 ? [0.45, 0.45, 0.45] : u < 0.85 ? [0.8, 0.8, 0.8] : [1, 1, 1]), { magFilter: 'nearest', minFilter: 'nearest', wrapS: 'clamp', wrapT: 'clamp' });
/** Scratches that run around the middle of each tile. */
export const AROUND = picture((u, v) => {
    const r = Math.hypot(u - 0.5, v - 0.5) || 1;
    return [0.5 - (v - 0.5) / r / 2, 0.5 + (u - 0.5) / r / 2, 1];
});
/** A film from thin to thick. */
export const THICKNESS = grey((_, v) => v);

import type { DataTexture3D } from '@motionscript/sdk';

/** Small pictures made in code, so that a material scene shows a map's every channel and which way up it lies. */

const SIZE = 32;
type Texel = readonly [number, number, number] | readonly [number, number, number, number];

/** Texel by texel from the bottom left, `u` and `v` from 0 to 1. */
function picture(of: (u: number, v: number) => Texel, { width = SIZE, height = SIZE, ...more }: Partial<DataTexture3D> = {}): DataTexture3D {
    const data = Array.from({ length: width * height }, (_, i) => {
        const [r, g, b, a = 1] = of(((i % width) + 0.5) / width, (Math.floor(i / width) + 0.5) / height);
        return [r, g, b, a].map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255));
    });
    return { width, height, wrapS: 'repeat', wrapT: 'repeat', data: data.flat(), ...more };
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

/** One of the whole numbers from 0 to `n` for each pair, always the same. */
const pick = (a: number, b: number, n: number) => ((a * 73 + b * 151 + a * b * 37) % 97) % (n + 1);
/** A tile of 4 bricks across and 8 courses up: which brick is there, and how far its nearest joint is, in tiles. */
function brick(u: number, v: number) {
    const course = Math.floor(v * 8), x = (u * 4 + (course % 2) / 2) % 4;
    const [dx, dy] = [(x % 1) - 0.5, ((v * 8) % 1) - 0.5];
    return { tone: pick(Math.floor(x), course, 6) / 6, x: dx, y: dy, joint: Math.min((0.5 - Math.abs(dx)) / 4, (0.5 - Math.abs(dy)) / 8) };
}
const LARGE = { width: 128, height: 128 };
/** Bricks laid in a running bond, for `size: [1, 0.6]`: their colour, how they stand out of the joints, and how matt they are. */
export const BRICKS = {
    color: picture((u, v) => {
        const { tone, joint } = brick(u, v);
        return joint < 0.007 ? [0.7, 0.66, 0.6] : [0.5 + tone * 0.18, 0.22 + tone * 0.09, 0.16 + tone * 0.06];
    }, { ...LARGE, colorSpace: 'srgb', anisotropy: 8 }),
    normal: picture((u, v) => {
        const { x, y, joint } = brick(u, v);
        if (joint > 0.014) return [0.5, 0.5, 1];
        const across = (0.5 - Math.abs(x)) / 4 < (0.5 - Math.abs(y)) / 8;
        return [0.5 + (across ? Math.sign(x) * 0.3 : 0), 0.5 + (across ? 0 : Math.sign(y) * 0.3), 0.9];
    }, LARGE),
};
/** Long grain with darker lines in it, along u. */
export const GRAIN = picture((u, v) => {
    const wave = Math.sin(2 * Math.PI * (v * 7 + 0.18 * Math.sin(2 * Math.PI * u) + 0.1 * Math.sin(2 * Math.PI * (v * 3 + u))));
    const fine = pick(Math.floor(v * 128), 3, 8) / 8;
    const t = 0.62 + 0.24 * wave + 0.14 * fine;
    return [0.42 + 0.3 * t, 0.24 + 0.24 * t, 0.12 + 0.15 * t];
}, { ...LARGE, colorSpace: 'srgb', anisotropy: 8 });
/** Threads over and under each other, green up. */
export const WEAVE = picture((u, v) => {
    const over = (Math.floor(u * 2) + Math.floor(v * 2)) % 2 === 0;
    const across = Math.sin(2 * Math.PI * (over ? v : u) * 2) * 0.35;
    return [0.5 + (over ? 0 : across), 0.5 + (over ? across : 0), 0.9];
});

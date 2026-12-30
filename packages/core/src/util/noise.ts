/**
 * The noise a shader has under the same names (`renderer/src/shaders/lib.wgsl`), with the same answers: ground a shader
 * raises and code that stands things on it agree. A graphics card works in 32 bits and the hash turns the last of them
 * into another number, so every step here is rounded as it is there, in the same order. Change neither side alone.
 */
const f32 = Math.fround;
const fract = (v: number): number => f32(v - Math.floor(v));

const STEP = f32(0.1031);
const APART = f32(33.33);
const APART3 = f32(31.32);

function mixHash(a: number, b: number, c: number, ra: number, rb: number, rc: number): number {
    const d = f32(f32(f32(a * ra) + f32(b * rb)) + f32(c * rc));
    return fract(f32(f32(f32(a + d) + f32(b + d)) * f32(c + d)));
}

/** The hash of a corner, from {@link fract} of each coordinate times {@link STEP}: neighbours share those. */
const hash = (a: number, b: number): number => mixHash(a, b, a, f32(b + APART), f32(a + APART), f32(a + APART));
const hash3 = (a: number, b: number, c: number): number => mixHash(a, b, c, f32(c + APART3), f32(b + APART3), f32(a + APART3));
const step = (whole: number): number => fract(f32(whole * STEP));

/** 0 to 1 with no slope or bend at either end, so cells join without a crease. */
const ease = (t: number): number => f32(f32(f32(t * t) * t) * f32(f32(t * f32(f32(t * 6) - 15)) + 10));
const mix = (a: number, b: number, t: number): number => f32(f32(a * f32(1 - t)) + f32(b * t));

/** Smooth noise over a plane, 0 to 1 and about 0.5, with one bump to a unit. The same answer as a shader's `noise(vec2f(x, y))`. */
export function noise(x: number, y: number): number {
    x = f32(x);
    y = f32(y);
    const i = Math.floor(x), j = Math.floor(y);
    const u = ease(f32(x - i)), v = ease(f32(y - j));
    const a = step(i), a1 = step(f32(i + 1)), b = step(j), b1 = step(f32(j + 1));
    return mix(mix(hash(a, b), hash(a1, b), u), mix(hash(a, b1), hash(a1, b1), u), v);
}

/** {@link noise} through space. The same answer as a shader's `noise3(vec3f(x, y, z))`. */
export function noise3(x: number, y: number, z: number): number {
    x = f32(x);
    y = f32(y);
    z = f32(z);
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
    const u = ease(f32(x - i)), v = ease(f32(y - j)), w = ease(f32(z - k));
    const a = step(i), a1 = step(f32(i + 1)), b = step(j), b1 = step(f32(j + 1)), c = step(k), c1 = step(f32(k + 1));
    return mix(
        mix(mix(hash3(a, b, c), hash3(a1, b, c), u), mix(hash3(a, b1, c), hash3(a1, b1, c), u), v),
        mix(mix(hash3(a, b, c1), hash3(a1, b, c1), u), mix(hash3(a, b1, c1), hash3(a1, b1, c1), u), v),
        w,
    );
}

const OCTAVES = 5;
const COS = f32(1.6), SIN = f32(1.2);
const SCALE3 = f32(2.03), SHIFT_X = f32(17.1), SHIFT_Y = f32(9.2), SHIFT_Z = f32(3.7);

/** Five layers of {@link noise}, each half as strong and twice as fine: hills, clouds, rust. 0 to 0.97, about 0.48. The same answer as a shader's `fbm(vec2f(x, y))`. */
export function fbm(x: number, y: number): number {
    x = f32(x);
    y = f32(y);
    let sum = 0;
    for (let i = 0, amp = 0.5; i < OCTAVES; i++, amp *= 0.5) {
        sum = f32(sum + f32(amp * noise(x, y)));
        const turned = f32(f32(x * COS) - f32(y * SIN));
        y = f32(f32(x * SIN) + f32(y * COS));
        x = turned;
    }
    return sum;
}

/** {@link fbm} through space, for what has no flat side, or with time as `z`. The same answer as a shader's `fbm3(vec3f(x, y, z))`. */
export function fbm3(x: number, y: number, z: number): number {
    x = f32(x);
    y = f32(y);
    z = f32(z);
    let sum = 0;
    for (let i = 0, amp = 0.5; i < OCTAVES; i++, amp *= 0.5) {
        sum = f32(sum + f32(amp * noise3(x, y, z)));
        const [px, py] = [x, y];
        x = f32(f32(z * SCALE3) + SHIFT_X);
        y = f32(f32(px * SCALE3) + SHIFT_Y);
        z = f32(f32(py * SCALE3) + SHIFT_Z);
    }
    return sum;
}

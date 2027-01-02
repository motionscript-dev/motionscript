// Whether a list of copies is the one that was sent, told by reading it beside the words that were (`writePlaces` and the colours
// after it in encode.ts) and writing nothing. A component that draws anew each frame mostly draws the same hundred thousand trees.

import { isFlat3D, parseColor, type Color, type Instances3DInput, type Transform3D, type Vector3Input } from "@motionscript/core";

const fround = Math.fround;
/** What a place may say here, as the flags in encode.ts. One that says more is written out to be compared. */
const POSITION = 1, ROTATION = 2, QUATERNION = 4, SCALE = 8, LOOKS = 16, HIDDEN = 32;
const TURNED_XYZ = 0;
/** Colour names kept at hand while a list is read. */
const FEW = 8;

/** Whether `of` and `colors` would be written as `words`. False where it takes writing them to tell. */
export function isAsSent(words: Uint32Array, of: Instances3DInput, colors: readonly Color[] | undefined): boolean {
    const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
    const at = isFlat3D(of) ? flatEnd(words, floats, of) : plainEnd(words, floats, of) ?? listEnd(words, floats, of);
    return at > 0 && sameColors(words, floats, at, colors ?? []);
}

function flatEnd(words: Uint32Array, floats: Float32Array, { positions, rotations, scales }: Extract<Instances3DInput, { positions: unknown }>): number {
    const n = positions.length / 3;
    if (words[0] !== 1 || words[1] !== n || words[2] !== (n && scales ? scales.length / n : 0) || words[3] !== (rotations ? 1 : 0)) return 0;
    let at = 4;
    for (const numbers of [positions, rotations, scales]) {
        if (!numbers) continue;
        for (let i = 0; i < numbers.length; i++) if (floats[at + i] !== fround(numbers[i])) return 0;
        at += numbers.length;
    }
    return at;
}

/**
 * `listEnd` of a list whose places are all written one way, as most are: a position, a turn of three angles and a scale, each in an
 * array, or some of them. Null of any other. Apart from `listEnd` because a loop that has met places of many kinds reads each
 * several times slower.
 */
function plainEnd(words: Uint32Array, floats: Float32Array, of: readonly Transform3D[]): number | null {
    if (words[0] !== 0 || words[1] !== of.length) return 0;
    const flags = words[2], n = of.length;
    if (n === 0 || flags & ~(POSITION | ROTATION | SCALE)) return null;
    let at = 2;
    for (let i = 0; i < n; i++) {
        const t = of[i];
        if (!t || t.quaternion !== undefined || t.lookAt !== undefined || t.shadow != null || t.renderOrder !== undefined || t.visible === false) return null;
        if (words[at++] !== flags) return null;
        const { position, rotation, scale } = t;
        if (flags & POSITION) {
            if (!Array.isArray(position) || position.length !== 3) return null;
            if (floats[at] !== fround(position[0]) || floats[at + 1] !== fround(position[1]) || floats[at + 2] !== fround(position[2])) return 0;
            at += 3;
        } else if (position !== undefined) return 0;
        if (flags & ROTATION) {
            if (!Array.isArray(rotation) || rotation.length !== 3 || words[at + 3] !== TURNED_XYZ) return null;
            if (floats[at] !== fround(rotation[0]) || floats[at + 1] !== fround(rotation[1]) || floats[at + 2] !== fround(rotation[2])) return 0;
            at += 4;
        } else if (rotation !== undefined) return 0;
        if (flags & SCALE) {
            if (typeof scale === "number") {
                const s = fround(scale);
                if (floats[at] !== s || floats[at + 1] !== s || floats[at + 2] !== s) return 0;
            } else {
                if (!Array.isArray(scale) || scale.length !== 3) return null;
                if (floats[at] !== fround(scale[0]) || floats[at + 1] !== fround(scale[1]) || floats[at + 2] !== fround(scale[2])) return 0;
            }
            at += 3;
        } else if (scale !== undefined) return 0;
    }
    return at;
}

function listEnd(words: Uint32Array, floats: Float32Array, of: readonly Transform3D[]): number {
    if (words[0] !== 0 || words[1] !== of.length) return 0;
    let at = 2;
    for (let i = 0; i < of.length; i++) {
        const t = of[i];
        if (!t || t.shadow != null || t.renderOrder !== undefined) return 0;
        const { position, rotation, quaternion, scale, lookAt } = t;
        const flags = (position !== undefined ? POSITION : 0) | (rotation !== undefined ? ROTATION : 0) | (quaternion !== undefined ? QUATERNION : 0)
            | (scale !== undefined ? SCALE : 0) | (lookAt !== undefined ? LOOKS : 0) | (t.visible === false ? HIDDEN : 0);
        if (words[at++] !== flags) return 0;
        if (position !== undefined) { if (!sameVector(floats, at, position)) return 0; at += 3; }
        if (rotation !== undefined) {
            const { order } = rotation as { order?: string };
            if (!sameVector(floats, at, rotation as Vector3Input) || (order !== undefined && order !== "XYZ") || words[at + 3] !== TURNED_XYZ) return 0;
            at += 4;
        }
        if (quaternion !== undefined) {
            const q = quaternion;
            if (floats[at] !== fround(q.x) || floats[at + 1] !== fround(q.y) || floats[at + 2] !== fround(q.z) || floats[at + 3] !== fround(q.w)) return 0;
            at += 4;
        }
        if (scale !== undefined) { if (!sameVector(floats, at, scale)) return 0; at += 3; }
        if (lookAt !== undefined) { if (!sameVector(floats, at, lookAt as Vector3Input)) return 0; at += 3; }
    }
    return at;
}

function sameVector(floats: Float32Array, at: number, v: unknown): boolean {
    if (typeof v === "number") { const s = fround(v); return floats[at] === s && floats[at + 1] === s && floats[at + 2] === s; }
    if (Array.isArray(v)) return floats[at] === fround(v[0] ?? 0) && floats[at + 1] === fround(v[1] ?? 0) && floats[at + 2] === fround(v[2] ?? 0);
    const { x, y, z } = v as { x?: number; y?: number; z?: number };
    return floats[at] === fround(x ?? 0) && floats[at + 1] === fround(y ?? 0) && floats[at + 2] === fround(z ?? 0);
}

function sameColors(words: Uint32Array, floats: Float32Array, at: number, colors: readonly Color[]): boolean {
    if (words[at++] !== colors.length || words.length !== at + colors.length * 4) return false;
    // By name a colour may be the theme's, so a name is asked for again each frame. Most lists go round a few.
    const names: string[] = [], known: (readonly number[])[] = [];
    for (const c of colors) {
        let rgba = c as readonly number[];
        if (typeof c === "string") {
            let k = names.indexOf(c);
            if (k < 0) {
                k = names.length < FEW ? names.length : FEW - 1;
                names[k] = c;
                known[k] = parseColor(c) as readonly number[];
            }
            rgba = known[k];
        }
        if (floats[at] !== fround(rgba[0]) || floats[at + 1] !== fround(rgba[1]) || floats[at + 2] !== fround(rgba[2]) || floats[at + 3] !== fround(rgba[3] ?? 1)) return false;
        at += 4;
    }
    return true;
}

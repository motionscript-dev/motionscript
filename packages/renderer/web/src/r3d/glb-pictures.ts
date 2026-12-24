// The pictures of a material as a GLB takes them: PNG files with their first row at the top, and UVs that say outright
// where each corner is on them. glTF has one place for all of a mesh, where `maps.size` measures each piece of it.

import {
    isDataTexture3D, resolveTexture3D,
    type BufferGeometry3D, type DataTexture3D, type ImageTexture3D, type MaterialPlacement3D, type Texture3D,
} from "@motionscript/core";
import { placementRows } from "./materials";
import { greenIsUp, isPicture3D } from "./textures";

/** Straight-alpha RGBA8, first row at the top. */
export interface Pixels {
    width: number;
    height: number;
    data: Uint8Array;
}

export interface GlbHost {
    /** A loaded image, or `null`. */
    image(src: string): Pixels | null;
    png(pixels: Pixels): Uint8Array;
    /** How the UVs of a mesh lie on it, four numbers a vertex, as `charts.rs` in the renderer measures them. */
    measure(positions: Float32Array, normals: Float32Array, uvs: Float32Array, indices: Uint32Array): Float32Array;
}

/** A picture that can be read here: not a live surface, whose pixels only the GPU has. */
export type Readable = ImageTexture3D | DataTexture3D;

export function readable(texture: Texture3D | undefined): Readable | null {
    if (!isPicture3D(texture)) return null;
    const t = resolveTexture3D(texture) as Readable;
    return "src" in t || isDataTexture3D(t) ? t : null;
}

/** Turned so that v counts up from the last row, whatever the texture says of itself. `ways`: a picture of directions, whose green points up. */
export function pixelsOf(t: Readable, host: GlbHost, ways = false): Pixels | null {
    const own = "src" in t ? host.image(t.src) : { width: t.width, height: t.height, data: Uint8Array.from(t.data) };
    if (!own) return null;
    const out = (t.flipY ?? !isDataTexture3D(t)) ? own : turned(own);
    if (ways && !greenIsUp(t)) for (let i = 1; i < out.data.length; i += 4) out.data[i] = 255 - out.data[i];
    return out;
}

function turned({ width, height, data }: Pixels): Pixels {
    const out = new Uint8Array(data.length), row = width * 4;
    for (let y = 0; y < height; y++) out.set(data.subarray(y * row, (y + 1) * row), (height - 1 - y) * row);
    return { width, height, data: out };
}

/** One picture out of channels of several: `[picture, channel]`, or what fills it. As large as the largest of them. */
export function pack(channels: readonly (readonly [Pixels, number] | number)[]): Pixels {
    const from = channels.flatMap((c) => (typeof c === "number" ? [] : [c[0]]));
    const width = Math.max(...from.map((p) => p.width)), height = Math.max(...from.map((p) => p.height));
    const data = new Uint8Array(width * height * 4);
    channels.forEach((c, k) => {
        if (typeof c === "number") {
            for (let i = k; i < data.length; i += 4) data[i] = c;
            return;
        }
        const [p, channel] = c;
        for (let y = 0; y < height; y++) {
            const row = Math.floor((y * p.height) / height) * p.width;
            for (let x = 0; x < width; x++) data[(y * width + x) * 4 + k] = p.data[(row + Math.floor((x * p.width) / width)) * 4 + channel];
        }
    });
    return { width, height, data };
}

/** Colours given as light, gamma-encoded as glTF has them. */
export function encoded({ width, height, data }: Pixels): Pixels {
    const out = Uint8Array.from(data, (v, i) => {
        const c = v / 255;
        return i % 4 === 3 ? v : Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
    });
    return { width, height, data: out };
}

/** As in `mesh/vertex.wgsl`. */
const MOST_STRETCH = 0.5;

/** Where each vertex is on pictures laid by `place`, v counting down as in glTF. */
export function placedUvs(g: BufferGeometry3D, index: Uint32Array, place: MaterialPlacement3D, host: GlbHost): Float32Array {
    const uv = g.uv!, n = Math.floor(uv.length / 2);
    const [a, b, c, d, e, f] = placementRows(place);
    const lay = place.size && host.measure(Float32Array.from(g.position), Float32Array.from(g.normal ?? []), Float32Array.from(uv), index);
    // How long a unit of u and of v is, as `laid_uv` in `mesh/vertex.wgsl` has it.
    const unit = (i: number, axis: 0 | 1): number => {
        if (!lay) return 1;
        const scale = lay[i * 4 + axis];
        if (!(scale > 0)) return 1;
        const around = lay[i * 4 + 2 + axis] * scale * (axis === 0 ? Math.hypot(a, d) : Math.hypot(b, e));
        const tiles = Math.round(around), stretch = tiles / Math.max(around, 1e-6);
        return tiles >= 1 && Math.abs(stretch - 1) <= MOST_STRETCH ? scale * stretch : scale;
    };
    const out = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
        const u = uv[i * 2] * unit(i, 0), v = uv[i * 2 + 1] * unit(i, 1);
        out[i * 2] = a * u + b * v + c;
        out[i * 2 + 1] = 1 - (d * u + e * v + f);
    }
    return out;
}

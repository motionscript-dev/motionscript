// The pictures of a 3D scene: which the host must bring, as what, and how each is sampled.

import {
    isDataTexture3D, isNoiseTexture3D, resolveTexture3D,
    type DataTexture3D, type GpuTextureRef3D, type ImageTexture3D, type NoiseTexture3D, type SurfaceTexture3D, type Texture3D,
} from "@motionscript/core";
import type { ModelTexture } from "./gltf";
import type { WordWriter } from "./programs";

/** What a picture's texels are, as `TextureKind` in ms-render3d numbers them: measurements, sRGB colours, or normals. */
export const TEXELS = { data: 0, color: 1, normal: 2 } as const;
export type Texels = keyof typeof TEXELS;

/** A texture that has pixels. */
export type Picture3D = Exclude<Texture3D, NoiseTexture3D>;

/** A texture the host must provide to the renderer under `id`. */
export interface TextureRequest {
    id: number;
    kind: number;
    texture: ImageTexture3D | DataTexture3D | SurfaceTexture3D;
    /** The image it is bound to. */
    bound?: number;
}

interface Held {
    readonly request: TextureRequest;
    readonly key: unknown;
    revision: number | undefined;
    used: number;
}

/** Frames a texture outlives its last use by. */
const KEPT = 120;
/** The most bytes of drawn and given pixels kept that no material reads any more. An image has no part in it: it would have to be loaded again. */
const KEPT_BYTES = 64 * 2 ** 20;

/** With its smaller levels; 0 for an image, whose size only its file tells. */
const bytesOf = (t: TextureRequest["texture"]) => ("src" in t ? 0 : ((t.width ?? 0) * (t.height ?? 0) * 16) / 3);

/**
 * Texture identity across frames: an image by `src`, data and surfaces by descriptor object, once for each way it is
 * read. The host brings every request in `pending` (pixels for images and data, the 2D raster for surfaces) and clears it.
 */
export class TextureTable {
    private byKey = new Map<unknown, Map<number, Held>>();
    private next = 1;
    private frame = 0;
    readonly pending: TextureRequest[] = [];
    readonly all = new Map<number, TextureRequest>();

    id(texture: Picture3D, texels: Texels): number {
        const resolved = resolveTexture3D(texture) as TextureRequest["texture"];
        const key = "src" in resolved ? resolved.src : resolved;
        const kind = TEXELS[texels];
        let slot = this.byKey.get(key);
        if (!slot) this.byKey.set(key, (slot = new Map()));
        const revision = isDataTexture3D(resolved) ? resolved.revision : undefined;
        let held = slot.get(kind);
        if (!held) {
            const request = { id: this.next++, kind, texture: resolved };
            slot.set(kind, (held = { request, key, revision, used: this.frame }));
            this.pending.push(request);
            this.all.set(request.id, request);
        } else if (held.revision !== revision) {
            held.revision = revision;
            this.pending.push(held.request);
        }
        held.used = this.frame;
        return held.request.id;
    }

    begin(): void {
        this.frame++;
    }

    /** Ends a frame: forgets what none has drawn for a while, and returns its ids. */
    end(): number[] {
        const gone: number[] = [];
        const unread = [...this.byKey.values()].flatMap((slot) => [...slot.values()]).filter((held) => held.used !== this.frame);
        let bytes = 0;
        for (const { request, key, used } of unread.sort((a, b) => b.used - a.used)) {
            bytes += bytesOf(request.texture);
            if (this.frame - used < KEPT && (bytes <= KEPT_BYTES || "src" in request.texture)) continue;
            const slot = this.byKey.get(key)!;
            slot.delete(request.kind);
            if (slot.size === 0) this.byKey.delete(key);
            this.all.delete(request.id);
            gone.push(request.id);
        }
        return gone;
    }
}

/**
 * Images and surfaces have their first row at the top, plain data at the bottom, as three's `DataTexture` does. The
 * renderer takes a normal picture's first row for its top, which is where its green points, so such data goes over turned.
 */
const turned = (t: TextureRequest["texture"], kind: number) => kind === TEXELS.normal && isDataTexture3D(t);

/** Whether green, in a picture of directions, points the way v runs: not where its rows are turned from what such a picture has. */
export function greenIsUp(texture: Texture3D | undefined): boolean {
    if (!isPicture3D(texture)) return true;
    const t = resolveTexture3D(texture) as TextureRequest["texture"];
    return t.flipY === undefined || t.flipY === !isDataTexture3D(t);
}

/** The pixels of a data texture as the renderer takes them for `kind`. */
export function texelBytes(t: DataTexture3D, kind: number): Uint8Array {
    const bytes = t.data instanceof Uint8Array ? t.data : Uint8Array.from(t.data as ArrayLike<number>);
    if (!turned(t, kind)) return bytes;
    const row = t.width * 4;
    const out = new Uint8Array(bytes.length);
    for (let y = 0; y < t.height; y++) out.set(bytes.subarray(y * row, (y + 1) * row), (t.height - 1 - y) * row);
    return out;
}

export const WRAP: Record<string, number> = { clamp: 0, repeat: 1, mirror: 2 };

/** `anisotropy` as the sampler's two bits: 1x, or rounded up to 4x, 8x or 16x (the most WebGPU allows). */
function anisotropyLevel(anisotropy: number | undefined): number {
    const a = anisotropy ?? 1;
    return a <= 1 ? 0 : a <= 4 ? 1 : a <= 8 ? 2 : 3;
}

/** A generated texture's sampler, as the renderer keys it (`sampler_key`). */
export function gpuSampler(t: GpuTextureRef3D): number {
    return (WRAP[t.wrapS ?? "clamp"] ?? 0) | ((WRAP[t.wrapT ?? "clamp"] ?? 0) << 2)
        | (t.magFilter === "nearest" ? 16 : 0) | (t.minFilter === "nearest" ? 32 : 0) | (anisotropyLevel(t.anisotropy) << 6);
}

/** Whether `texture` has pixels, for the renderer to bind. */
export function isPicture3D(texture: Texture3D | undefined): texture is Picture3D {
    return texture !== undefined && !isNoiseTexture3D(texture);
}

/** What the texels of `texture` are where colours go. */
export function colorTexels(texture: Picture3D): Texels {
    return typeof texture !== "string" && texture.colorSpace === "linear" ? "data" : "color";
}

/** A picture: its id, and how it is sampled. `wrap` is what one that doesn't say does past its edges. */
export function writePicture(w: WordWriter, texture: Picture3D, texels: Texels, textures: TextureTable, wrap: "clamp" | "repeat" = "clamp"): void {
    const t = resolveTexture3D(texture) as TextureRequest["texture"];
    w.u(textures.id(texture, texels));
    const flip = (t.flipY ?? !isDataTexture3D(t)) !== turned(t, TEXELS[texels]);
    w.u((WRAP[t.wrapS ?? wrap] ?? 0) | ((WRAP[t.wrapT ?? wrap] ?? 0) << 2) | (flip ? 16 : 0)
        | (t.magFilter === "nearest" ? 32 : 0) | (t.minFilter === "nearest" ? 64 : 0) | (anisotropyLevel(t.anisotropy) << 7)
        | ((texture as ModelTexture).second ? 512 : 0));
}

// The engine's StorageAdapter for the wgpu renderer: assets decoded into what
// the adapter's render context paints with (images by asset key, video frames
// by source and time) and font bytes for ms-text. Bytes come through the
// host's `loadBytes` (a plain fetch by default), so a local store is honoured;
// images through its `ImageDecoder` (the browser's by default).

import { type AssetCatalog, type Canvas3DResourceKind, type DecodePolicy, type Disposer, type EnvironmentData3D, type Look3D, type Size2D, type Solid, StorageAdapter } from "@motionscript/core";
import type { VideoFrames } from "../adapter/video-frames";
import { assetKey, type Decoded } from "../adapter/driver";
import type { Panorama } from "../doc";
import { modelDecoders } from "../r3d/decoders";
import { decodeExr } from "../r3d/exr";
import { clusters } from "../r3d/clusters";
import { type ModelFile, readGltf } from "../r3d/gltf";
import { decodeHdr, type FloatImage, floatKind, lightOnly, linearOf, panoramaOf } from "../r3d/hdr";
import { readLook3D, type ReadLook3D } from "../r3d/looks";
import type { BuildSolid } from "../r3d/modeler";
import { type LetterShaper, SolidStore } from "../r3d/solid-store";
import { Sky } from "../r3d/sun";
import type { OutlineShaper } from "../svg/text-outlines";
import { pixelsOf } from "../native/recorder";
import { browserImages, decodeRaster, type DecodedSource, type ImageDecoder, type VectorImage } from "./images";
import { VideoReader } from "./video";
import type { VideoOpener } from "./videos";

/** WebGPU's guaranteed texture edge; larger images are downscaled to fit. */
const MAX_TEXTURE_EDGE = 8192;
/** A panorama lights and fills what is behind a scene; a larger one is halved until it fits. */
const MAX_PANORAMA = 4096;
interface VideoTrack {
    duration: number;
    reader: VideoReader;
    dispose(): void;
}

export interface FontFile {
    bytes: Uint8Array;
    family: string;
}

const timeKey = (time: number) => time.toFixed(4);

/** Joins the call already running for `key` instead of starting a second one. */
function once<T>(running: Map<string, Promise<T>>, key: string, start: () => Promise<T>): Promise<T> {
    const existing = running.get(key);
    if (existing) return existing;
    const job = start().finally(() => running.delete(key));
    running.set(key, job);
    return job;
}

async function fetchBytes(src: string): Promise<Blob> {
    const res = await fetch(src);
    if (!res.ok) throw new Error(`${src}: HTTP ${res.status}`);
    return res.blob();
}

/** `uri` as a file beside `src` writes it. */
function beside(src: string, uri: string): string {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(uri)) return uri;
    const path = src.replace(/[?#].*$/, "");
    const parts = `${path.slice(0, path.lastIndexOf("/") + 1)}${decodeURIComponent(uri)}`.split("/");
    const out: string[] = [];
    for (const part of parts) {
        if (part === ".." && out.length && out[out.length - 1] !== "..") out.pop();
        else if (part !== ".") out.push(part);
    }
    return out.join("/");
}

type LoadBytes = (src: string) => Promise<Blob>;
/** Bytes the host holds for a source, or `null`: never the network. */
export type LocalBytes = (src: string) => Promise<Blob | null>;

/** ms-text's calls core's text questions use (`engine/text.ts`): the page's WASM `MsText`, or a host's own. */
export interface Shaper {
    register_font(bytes: Uint8Array, family: string): number;
    measure_text(text: string, size: number, family: string, weight: number, letterSpacing: number, slant: number): Float32Array;
    text_block(text: string, runs: Float32Array, families: string, fontSize: number, minFontSize: number, lineHeight: number, align: number, valign: number, wrap: boolean, width: number, height: number): Float32Array;
    /** Letters as paths; without it an SVG has its text as text, and a solid no letters. */
    text_outlines?: OutlineShaper["text_outlines"];
    /** The WASM `merge_rings`, where a host has its own. */
    merge_rings?(points: Float32Array, counts: Uint32Array): ArrayLike<number>;
}

export interface StorageOptions {
    /** Fetches an asset's bytes; defaults to `fetch`, rejecting on a failed response. */
    loadBytes?: LoadBytes;
    /** The bytes the host already holds for a source, or `null`. */
    localBytes?: LocalBytes;
    /** Defaults to the browser's (`createImageBitmap`). */
    images?: ImageDecoder;
    /** How a video clip is opened for frame reads; the platform's (`@motionscript/browser`'s is mediabunny over WebCodecs). Without one, a video load rejects. */
    videos?: VideoOpener;
    /** The text shaper this adapter's fonts feed; defaults to the WASM `MsText`, which needs the renderer's WASM loaded. */
    createShaper?: () => Shaper;
    /** The solid modeler; defaults to its WASM file, loaded when a frame needs it. */
    buildSolid?: BuildSolid;
}

const sharedLoaders = new WeakMap<LoadBytes, LoadBytes>();

/**
 * `load`, joined page-wide while a request for the same source is out: every
 * adapter (each session, still and export has its own) asking for one file
 * while it is still arriving shares the one download.
 */
export function sharedLoader(load: LoadBytes): LoadBytes {
    let shared = sharedLoaders.get(load);
    if (!shared) {
        const running = new Map<string, Promise<Blob>>();
        shared = (src) => once(running, src, () => load(src));
        sharedLoaders.set(load, shared);
    }
    return shared;
}

export class WgpuStorageAdapter extends StorageAdapter implements VideoFrames {
    readonly images = new Map<string, Decoded>();
    readonly videos = new Map<string, VideoTrack>();
    /** Every font file registered so far, in order; renderers replay them. */
    readonly fonts: FontFile[] = [];
    private fontListeners = new Set<(font: FontFile) => void>();
    private registeredFamilies = new Set<string>();
    /** The video frames the latest render drew without (by source, then time). */
    private pending = new Map<string, Map<string, number>>();
    private pass = 0;
    private playing = false;
    /** What is drawn is an export or a still. */
    exact = false;
    /** SVGs by asset key, kept to rasterize again at the edge a draw needs. */
    private vectors = new Map<string, { vector: VectorImage; edge: number }>();
    /** Vector keys a draw wants sharper, and the long edge (px) it wants. */
    private upgrades = new Map<string, number>();
    /** Other work a settled frame waits for (a surface that can't show it yet): a promise while there is some. */
    private settlers = new Set<() => Promise<void> | null>();
    /** Panoramas and cube faces by asset key, and the panoramas made of faces. */
    private floats = new Map<string, FloatImage | Sky>();
    private cubes = new Map<string, Sky>();
    private models = new Map<string, ModelFile>();
    private modelClusters = new Map<string, () => void>();
    readonly solids: SolidStore;
    /** Set by `shaperFor`, whose fonts are this adapter's. */
    letters: LetterShaper | null = null;
    private audioData = new Map<string, Promise<ArrayBuffer>>();
    /** Loads in flight, so a second ask joins the first (font weights share a family's files). */
    private imageLoads = new Map<string, Promise<void>>();
    private videoLoads = new Map<string, Promise<void>>();
    private fontLoads = new Map<string, Promise<boolean>>();
    private readonly loadBytes: LoadBytes;
    private readonly localBytes?: LocalBytes;
    private readonly decoder: ImageDecoder;
    private readonly opener?: VideoOpener;
    readonly createShaper?: () => Shaper;

    constructor(catalog: AssetCatalog, viewport: Size2D, readonly fps: number, options: StorageOptions = {}) {
        super(catalog, viewport);
        this.loadBytes = sharedLoader(options.loadBytes ?? fetchBytes);
        this.localBytes = options.localBytes;
        this.decoder = options.images ?? browserImages;
        this.opener = options.videos;
        this.createShaper = options.createShaper;
        this.solids = new SolidStore({ letters: () => this.letters, playing: () => this.playing, live: () => !this.exact, build: options.buildSolid });
    }

    /** The session's viewport, in scene units. */
    get size(): Size2D {
        return this.viewport;
    }

    /** Has `renderSettled` (exports, settled seeks) also wait for what `settler` reports pending. */
    addSettler(settler: () => Promise<void> | null): () => void {
        this.settlers.add(settler);
        return () => this.settlers.delete(settler);
    }

    /** What the last render drew without though it is on its way. */
    private coming = new Set<Promise<unknown>>();
    /** Whether the last render drew a video no frame of is decoded yet. */
    private unseen = false;

    /** Whether the last render had all it drew with, but for what can't be had. */
    get complete(): boolean {
        return this.coming.size === 0 && !this.unseen;
    }

    private lacks(load: Promise<unknown> | undefined): null {
        if (load) this.coming.add(load);
        return null;
    }

    lacksImage(src: string): void {
        this.lacks(this.imageLoads.get(assetKey(src)));
    }

    /** What the clip is going to draw in 3D , each once; renderers replay them. */
    readonly looks3d = new Map<string, ReadLook3D>();
    private lookListeners = new Set<(look: ReadLook3D) => void>();

    /** Calls `listener` for each 3D look asked for from now on. */
    onLook3D(listener: (look: ReadLook3D) => void): () => void {
        this.lookListeners.add(listener);
        return () => this.lookListeners.delete(listener);
    }

    override async prepare3D(look: Look3D): Promise<void> {
        if (look.kind === "model") await this.loadResource3D("gltf", look.src).catch(() => {}); // Said by its own load.
        const read = readLook3D(look, look.kind === "model" ? this.model(look.src) : null);
        this.looks3d.set(JSON.stringify(look), read);
        for (const listener of this.lookListeners) listener(read);
    }

    /** The built-in effects the clip is going to draw with. */
    readonly effects = new Set<string>();
    private effectListeners = new Set<(type: string) => void>();

    /** Calls `listener` for each built-in effect asked for from now on. */
    onEffect(listener: (type: string) => void): () => void {
        this.effectListeners.add(listener);
        return () => this.effectListeners.delete(listener);
    }

    override prepareEffect(type: string): void {
        if (this.effects.has(type)) return;
        this.effects.add(type);
        for (const listener of this.effectListeners) listener(type);
    }

    /** Calls `listener` for each font registered from now on. */
    onFont(listener: (font: FontFile) => void): () => void {
        this.fontListeners.add(listener);
        return () => this.fontListeners.delete(listener);
    }

    loadImage(src: string): Promise<void> {
        const key = assetKey(src);
        if (this.images.has(key)) return Promise.resolve();
        return once(this.imageLoads, key, () => this.decodeImage(src, key));
    }

    private async decodeImage(src: string, key: string): Promise<void> {
        const url = this.url(src, (c) => c.getImageMeta(src));
        const blob = await this.loadBytes(url);
        let bitmap;
        if (blob.type === "image/svg+xml" || /\.svg(\?|#|$)/i.test(url)) {
            const vector = await this.decoder.vector(blob);
            bitmap = vector.image;
            const edge = Math.max(bitmap.width, bitmap.height);
            if (edge > MAX_TEXTURE_EDGE) {
                const k = MAX_TEXTURE_EDGE / edge;
                this.decoder.close(bitmap);
                bitmap = await vector.rasterize(Math.max(1, Math.round(bitmap.width * k)), Math.max(1, Math.round(bitmap.height * k)));
            }
            this.vectors.set(key, { vector, edge: Math.max(bitmap.width, bitmap.height) });
        } else {
            bitmap = await decodeRaster(this.decoder, blob, MAX_TEXTURE_EDGE);
        }
        this.images.set(key, { bitmap, bytes: new Uint8Array(0), width: bitmap.width, height: bitmap.height });
    }

    override async loadFile(src: string): Promise<ArrayBuffer> {
        return (await this.loadBytes(this.fileUrl(src))).arrayBuffer();
    }

    override async loadResource3D(kind: Canvas3DResourceKind, src: string): Promise<Disposer | void> {
        const key = assetKey(src);
        if (kind === "gltf") {
            if (!this.models.has(key)) await once(this.imageLoads, `model:${key}`, () => this.readModel(src, key));
            return () => this.dropModel(key);
        }
        if (kind !== "hdr" && kind !== "exr") return;
        if (!this.floats.has(key)) await once(this.imageLoads, `float:${key}`, () => this.decodeFloats(src, key));
        return () => {
            this.floats.delete(key);
            this.cubes.clear();
        };
    }

    private async decodeFloats(src: string, key: string): Promise<void> {
        const blob = await this.loadBytes(this.fileUrl(src));
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const kind = floatKind(bytes);
        if (kind === "hdr") this.floats.set(key, decodeHdr(bytes));
        else if (kind === "exr") this.floats.set(key, lightOnly(await decodeExr(bytes)));
        else {
            const picture = await decodeRaster(this.decoder, blob, MAX_PANORAMA);
            this.floats.set(key, linearOf(picture.width, picture.height, "data" in picture ? picture.data : pixelsOf(picture as never, {}).rgba));
            this.decoder.close(picture);
        }
    }

    override loadModeler(): Promise<void> {
        return this.solids.load();
    }

    override prepareSolid(solid: Solid, slot?: string): void {
        this.solids.prepare(solid, slot);
    }

    model(src: string): ModelFile | null {
        const key = assetKey(src);
        return this.models.get(key) ?? this.lacks(this.imageLoads.get(`model:${key}`));
    }

    /** A model's images join the others, under keys of their own. */
    private async readModel(src: string, key: string): Promise<void> {
        const bytes = async (s: string) => new Uint8Array(await (await this.loadBytes(this.fileUrl(s))).arrayBuffer());
        const file = await readGltf(await bytes(src), {
            decoders: modelDecoders,
            file: (uri) => bytes(beside(src, uri)),
            image: async (index, data, mimeType) => {
                const name = `model:${key}#${index}`;
                const picture = await decodeRaster(this.decoder, new Blob([data as BlobPart], { type: mimeType ?? "" }), MAX_TEXTURE_EDGE);
                this.images.set(name, { bitmap: picture, bytes: new Uint8Array(0), width: picture.width, height: picture.height });
                return name;
            },
        });
        this.models.set(key, file);
        if (file.clusters) this.modelClusters.set(key, clusters.file(file.clusters));
    }

    private dropModel(key: string): void {
        this.models.delete(key);
        this.modelClusters.get(key)?.();
        this.modelClusters.delete(key);
        for (const [name, image] of this.images) {
            if (!name.startsWith(`model:${key}#`)) continue;
            this.images.delete(name);
            // Still painted by a doc until the next frame replaces it.
            queueMicrotask(() => this.decoder.close(image.bitmap));
        }
    }

    panorama(environment: EnvironmentData3D): Panorama | null {
        const sky = this.sky(environment);
        return (environment.sun && sky?.withoutSun()) || (sky?.whole ?? null);
    }

    private sky({ src, faces }: EnvironmentData3D): Sky | null {
        if (src !== undefined) {
            const key = assetKey(src);
            let image = this.floats.get(key);
            if (image && !(image instanceof Sky)) this.floats.set(key, (image = new Sky(image, MAX_PANORAMA)));
            return image ?? this.lacks(this.imageLoads.get(`float:${key}`));
        }
        if (!faces) return null;
        const key = faces.map(assetKey).join("|");
        let cube = this.cubes.get(key);
        if (!cube) {
            const images = faces.map((f) => this.floats.get(assetKey(f)) ?? this.lacks(this.imageLoads.get(`float:${assetKey(f)}`)));
            if (images.some((i) => !i || i instanceof Sky)) return null;
            this.cubes.set(key, (cube = new Sky(panoramaOf(images as FloatImage[]), MAX_PANORAMA)));
        }
        return cube;
    }

    loadVideo(src: string): Promise<void> {
        const key = assetKey(src);
        if (this.videos.has(key)) return Promise.resolve();
        return once(this.videoLoads, key, () => this.openVideo(src, key));
    }

    private async openVideo(src: string, key: string): Promise<void> {
        if (!this.opener) throw new Error(`loadVideo(${src}): this storage adapter was given no video opener (StorageOptions.videos)`);
        const video = await this.opener.open(src, {
            address: () => this.url(src, (c) => c.getVideoMeta(src)),
            bytes: (url) => this.loadBytes(url),
            local: this.localBytes,
        });
        const reader = new VideoReader(video.duration, video.frames, video.width * video.height * 4);
        reader.setPlaying(this.playing);
        this.videos.set(key, { duration: video.duration, reader, dispose: () => video.dispose() });
    }

    videoFrame(src: string, time: number): DecodedSource | null {
        const key = assetKey(src);
        const video = this.videos.get(key);
        if (!video) return this.lacks(this.videoLoads.get(key));
        if (this.playing) video.reader.follow(time, this.pass);
        const exact = video.reader.frameAt(time);
        if (exact) return exact;
        // By time as well: an echo asks for several frames of one clip at once.
        let times = this.pending.get(key);
        if (!times) this.pending.set(key, (times = new Map()));
        times.set(timeKey(time), time);
        // The nearest answer keeps playback from flashing empty while the
        // exact frame decodes; a settled render waits for it.
        const near = video.reader.nearest(time);
        if (!near && !video.reader.isEmpty(time)) this.unseen = true;
        return near;
    }

    /** A render starts: what an earlier one drew without is no longer wanted. */
    beginPass(): void {
        this.pass++;
        this.solids.begin();
        this.pending.clear();
        this.coming.clear();
        this.unseen = false;
    }

    override setDecodePolicy(policy: DecodePolicy): void {
        this.exact = policy === "exact";
    }

    override setPlaying(playing: boolean): void {
        this.playing = playing;
        for (const video of this.videos.values()) video.reader.setPlaying(playing);
    }

    /**
     * A draw of `src` covering `edge` device px along its long side. An SVG
     * has no resolution of its own, so one drawn larger than its raster is
     * rasterized again, at the next power-of-two multiple of its natural size.
     */
    wantImageEdge(src: string, edge: number): void {
        const key = assetKey(src);
        const vector = this.vectors.get(key);
        const image = this.images.get(key);
        if (!vector || !image || edge <= vector.edge) return;
        const natural = Math.max(image.width, image.height);
        const level = Math.min(MAX_TEXTURE_EDGE, natural * 2 ** Math.ceil(Math.log2(edge / natural)));
        if (level > vector.edge && level > (this.upgrades.get(key) ?? 0)) this.upgrades.set(key, level);
    }

    override hasPendingUpgrades(): boolean {
        return this.upgrades.size > 0;
    }

    override async warmPendingUpgrades(): Promise<boolean> {
        if (this.upgrades.size === 0) return false;
        const jobs = [...this.upgrades];
        this.upgrades.clear();
        for (const [key, edge] of jobs) {
            const vector = this.vectors.get(key), image = this.images.get(key);
            if (!vector || !image) continue;
            const k = edge / Math.max(image.width, image.height);
            const old = image.bitmap;
            // The natural size stays what places it; only the raster grows.
            image.bitmap = await vector.vector.rasterize(Math.max(1, Math.round(image.width * k)), Math.max(1, Math.round(image.height * k)));
            vector.edge = edge;
            // Still painted by a doc until the next frame replaces it.
            queueMicrotask(() => this.decoder.close(old));
        }
        return true;
    }

    override hasPendingDecodes(): boolean {
        return this.pending.size > 0 || this.coming.size > 0 || this.solids.pending() !== null;
    }

    override async warmPendingDecodes(): Promise<boolean> {
        const other: Promise<unknown>[] = [...[...this.settlers].map((s) => s()), this.solids.pending()].filter((p) => p !== null);
        // What fails to load is drawn without; its loader says why.
        if (this.coming.size > 0) other.push(Promise.allSettled([...this.coming]));
        if (this.pending.size === 0 && other.length === 0) return false;
        const jobs = [...this.pending];
        this.pending.clear();
        await Promise.all([...jobs.map(([src, times]) => this.videos.get(src)?.reader.decode([...times.values()])), ...other]);
        return true;
    }

    async loadAudio(): Promise<void> {}

    fetchAudioData(src: string): Promise<ArrayBuffer> {
        let data = this.audioData.get(src);
        if (!data) {
            // A video's own soundtrack is asked for under the video's key.
            const url = this.url(src, (c) => {
                try {
                    return c.getAudioMeta(src);
                } catch {
                    return c.getVideoMeta(src);
                }
            });
            data = (async () => (await this.loadBytes(url)).arrayBuffer())();
            this.audioData.set(src, data);
            data.catch(() => this.audioData.delete(src));
        }
        return data.then((b) => b.slice(0));
    }

    /** Registers every face of the family once: each weight asks under its own key. */
    loadFont(key: string, fontFamily: string): Promise<boolean> {
        if (this.registeredFamilies.has(fontFamily)) return Promise.resolve(true);
        return once(this.fontLoads, fontFamily, () => this.registerFamily(key, fontFamily));
    }

    private async registerFamily(key: string, fontFamily: string): Promise<boolean> {
        const metas = this.catalog.getFontFamilyMetas(fontFamily);
        if (metas.length === 0) {
            if (this.getDecodePolicy() === "interactive") console.warn(`[WgpuStorageAdapter] No font manifest entry for "${key}".`);
            return false;
        }
        const sources = [...new Set(metas.map((m) => m.src))];
        const files = await Promise.all(sources.map(async (s) => new Uint8Array(await (await this.loadBytes(s)).arrayBuffer())));
        if (this.registeredFamilies.has(fontFamily)) return true;
        for (const bytes of files) {
            const font = { bytes, family: fontFamily };
            this.fonts.push(font);
            for (const listener of this.fontListeners) listener(font);
        }
        this.registeredFamilies.add(fontFamily);
        return true;
    }

    override dispose(): void {
        for (const image of this.images.values()) this.decoder.close(image.bitmap);
        this.images.clear();
        for (const video of this.videos.values()) {
            video.reader.close();
            video.dispose();
        }
        this.videos.clear();
        this.pending.clear();
        this.vectors.clear();
        this.upgrades.clear();
        this.floats.clear();
        this.cubes.clear();
        this.models.clear();
        this.modelClusters.forEach((drop) => drop());
        this.modelClusters.clear();
        this.coming.clear();
        this.fontListeners.clear();
        this.imageLoads.clear();
        this.videoLoads.clear();
        this.fontLoads.clear();
        super.dispose();
    }

    /** The address a source's bytes live at: the manifest's, else the source itself. */
    private fileUrl(src: string): string {
        return this.url(src, (c) => c.getFileMeta?.(src) ?? c.getImageMeta(src));
    }

    private url(src: string, meta: (catalog: AssetCatalog) => { src?: string }): string {
        try {
            return meta(this.catalog).src || src;
        } catch {
            return src;
        }
    }
}

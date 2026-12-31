// How the storage adapter turns image bytes into something the doc paints
// with. A browser decodes into ImageBitmaps; a host without one (Node) hands
// in decoders that return premultiplied pixels (`RgbaImage`).

import type { RgbaImage } from "../doc";

export type DecodedSource = ImageBitmap | RgbaImage;

/** An SVG, kept so it can be drawn again at the size a draw needs. */
export interface VectorImage {
    /** At its own size. */
    readonly image: DecodedSource;
    /** Drawn again at `width`×`height` px (stretched). */
    rasterize(width: number, height: number): Promise<DecodedSource>;
}

export interface ImageDecoder {
    /** A raster image's bytes, no larger than `maxEdge` px along its long side. */
    raster(blob: Blob, maxEdge: number): Promise<DecodedSource>;
    vector(svg: Blob): Promise<VectorImage>;
    /** Straight-alpha pixels as a source. Without it they are premultiplied here. */
    pixels?(pixels: RgbaImage): Promise<DecodedSource>;
    /** Releases a source no draw will use again. */
    close(image: DecodedSource): void;
}

/** The browser's decoders: `createImageBitmap`, and an `<img>` for SVG. */
export const browserImages: ImageDecoder = {
    async raster(blob, maxEdge) {
        let bitmap = await createImageBitmap(blob, { colorSpaceConversion: "none" });
        const edge = Math.max(bitmap.width, bitmap.height);
        if (edge > maxEdge) {
            const k = maxEdge / edge;
            const scaled = await createImageBitmap(bitmap, {
                resizeWidth: Math.max(1, Math.round(bitmap.width * k)),
                resizeHeight: Math.max(1, Math.round(bitmap.height * k)),
                resizeQuality: "high",
            });
            bitmap.close();
            bitmap = scaled;
        }
        return bitmap;
    },
    async vector(svg) {
        // createImageBitmap can't decode SVG; an <img> can.
        const img = new Image();
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(await svg.text())}`;
        await img.decode();
        return {
            image: await createImageBitmap(img),
            async rasterize(width, height) {
                const canvas = new OffscreenCanvas(width, height);
                canvas.getContext("2d")!.drawImage(img, 0, 0, width, height);
                return createImageBitmap(canvas);
            },
        };
    },
    pixels: ({ width, height, data }) =>
        createImageBitmap(new ImageData(new Uint8ClampedArray(data.buffer as ArrayBuffer, data.byteOffset, data.length), width, height), { colorSpaceConversion: "none" }),
    close(image) {
        if ("close" in image) image.close();
    },
};

/** `decoder.raster`, and KTX2 files, which no host decodes. */
export async function decodeRaster(decoder: ImageDecoder, blob: Blob, maxEdge: number): Promise<DecodedSource> {
    const head = new Uint8Array(await blob.slice(0, 7).arrayBuffer());
    if (head[0] !== 0xab || String.fromCharCode(...head.subarray(1)) !== "KTX 20") return decoder.raster(blob, maxEdge);
    const { unpackKtx2 } = await import("../r3d/ktx2");
    const pixels = await unpackKtx2(new Uint8Array(await blob.arrayBuffer()), maxEdge);
    if (decoder.pixels) return decoder.pixels(pixels);
    const { data } = pixels;
    for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) data[i + c] = Math.round((data[i + c]! * data[i + 3]!) / 255);
    return pixels;
}

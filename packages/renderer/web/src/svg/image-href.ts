// An image asset's pixels as a PNG data URL, for an export to embed (browser only).

import type { ImageAsset, RgbaImage } from "../doc";

const isRgba = (s: unknown): s is RgbaImage => !!s && typeof s === "object" && "data" in s && (s as RgbaImage).data instanceof Uint8Array;

export function imageDataUrl(asset: ImageAsset): string | null {
    const src = asset.source;
    if (!src || typeof document === "undefined") return null;
    const w = Math.max(1, Math.round(asset.width)), h = Math.max(1, Math.round(asset.height));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    try {
        if (isRgba(src)) {
            // Premultiplied rows: a 2D canvas takes straight alpha.
            const px = new Uint8ClampedArray(src.data.length);
            for (let i = 0; i < px.length; i += 4) {
                const a = src.data[i + 3];
                const k = a ? 255 / a : 0;
                px[i] = src.data[i] * k;
                px[i + 1] = src.data[i + 1] * k;
                px[i + 2] = src.data[i + 2] * k;
                px[i + 3] = a;
            }
            ctx.putImageData(new ImageData(px, src.width, src.height), 0, 0);
        } else ctx.drawImage(src as CanvasImageSource, 0, 0, w, h);
        return canvas.toDataURL("image/png");
    } catch {
        return null;
    }
}

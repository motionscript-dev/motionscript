import fs from 'node:fs';
import path from 'node:path';
import type { ImageDecoder } from '@motionscript/renderer';
import { decodeImage, rasterizeSvg, resizeImage } from '@motionscript/renderer-native';
import { contentTypeOf, isWithin } from '../files.js';

/** The origin a document's relative `src` resolves against, as it did in the page. */
const ORIGIN = 'https://motion-script.local';

export interface AssetFiles {
    /** Relative sources resolve here; `..` or a symlink leading out is refused. */
    assetsDir: string;
    /** Files by URL path (percent-encoded), ahead of `assetsDir`. */
    serve?: Record<string, string>;
    /** Asked first, with the source as the document or manifest gives it; `null` falls through to the rest. */
    loadBytes?: (src: string) => Promise<Blob | null>;
}

/**
 * An asset's bytes as the page got them: the host's `loadBytes` first, then
 * `serve[pathname]` and `assetsDir` for a source relative to the origin root;
 * anything with a scheme of its own (`https:`, `data:`) from the network. A
 * missing file rejects.
 */
export function assetLoader(files: AssetFiles): (src: string) => Promise<Blob> {
    const root = path.resolve(files.assetsDir);
    return async (src) => {
        const held = files.loadBytes ? await files.loadBytes(src) : null;
        if (held) return held;
        const url = new URL(src, `${ORIGIN}/`);
        if (url.origin !== ORIGIN) {
            const res = await fetch(url);
            if (!res.ok) throw new Error(`${src}: HTTP ${res.status}`);
            return res.blob();
        }
        const served = files.serve?.[url.pathname];
        if (served) return fileBlob(served);
        let rel: string;
        try {
            rel = decodeURIComponent(url.pathname.replace(/^\//, ''));
        } catch {
            throw new Error(`${src}: asset not found`);
        }
        const file = path.resolve(root, rel);
        if (!isWithin(root, file) || !fs.existsSync(file) || !fs.statSync(file).isFile() || !isWithin(fs.realpathSync(root), fs.realpathSync(file))) {
            throw new Error(`${src}: asset not found in ${root}`);
        }
        return fileBlob(file);
    };
}

async function fileBlob(file: string): Promise<Blob> {
    return new Blob([await fs.promises.readFile(file)], { type: contentTypeOf(file) });
}

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

/** The addon's decoders, returning premultiplied pixels as the browser's image copy uploads them. */
export const nativeImages: ImageDecoder = {
    async raster(blob, maxEdge) {
        const image = decodeImage(await bytesOf(blob));
        const edge = Math.max(image.width, image.height);
        if (edge <= maxEdge) return image;
        const k = maxEdge / edge;
        return resizeImage(image, Math.max(1, Math.round(image.width * k)), Math.max(1, Math.round(image.height * k)));
    },
    async vector(blob) {
        const bytes = await bytesOf(blob);
        return {
            image: rasterizeSvg(bytes),
            rasterize: async (width, height) => rasterizeSvg(bytes, width, height),
        };
    },
    close() {},
};

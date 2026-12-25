import { pixelsOf } from "../native/recorder";
import type { MaskPicture } from "./scatter";

const known = new WeakMap<object, MaskPicture>();

/** How light a loaded picture is, less where it is clear; the same object for the same picture. */
export function grayOf(source: object): MaskPicture {
    let gray = known.get(source);
    if (!gray) {
        const { width, height, data } = "data" in source ? source as { width: number; height: number; data: Uint8Array } : (({ w, h, rgba }) => ({ width: w, height: h, data: rgba }))(pixelsOf(source as never, {}));
        const values = new Float32Array(width * height);
        for (let i = 0; i < values.length; i++) values[i] = (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 765 * (data[i * 4 + 3] / 255);
        known.set(source, (gray = { width, height, at: (x, y) => values[y * width + x] }));
    }
    return gray;
}

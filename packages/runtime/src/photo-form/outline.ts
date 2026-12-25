import { maskFromOutline } from "@motionscript/core";
import { cutOut, type CutOut, type Outline3D } from "../stage3d/cut-out";
import type { StagePicture3D } from "../stage3d/stage";
import type { Plane } from "./plane";

export interface Tightened { inside: Plane; /** 1 where nothing can be said. */ hidden: Plane | null; cut: CutOut }

/**
 * A rough outline moved to the thing's edge. What that cuts away and is not like the wall right beside it stays open, as may a
 * shadowed part before a dark wall: a strip of wall taken for the thing grows fins, a strip of the thing taken for wall eats it.
 */
export function tightened(picture: StagePicture3D, rough: Outline3D, hidden: Plane | null = null): Tightened {
    const { width, height, data } = picture, cut = cutOut(picture, rough), maskOf = (rings: Outline3D) => maskFromOutline(width, height, rings).data;
    const inside = maskOf(cut.outline), wide = maskOf(rough), open = hidden ? hidden.data.slice() : new Float32Array(width * height), long = Math.max(width, height);
    const reach = Math.ceil(long * 0.007), step = Math.max(1, Math.round(reach / 8)), grow = Math.max(2, Math.round(long * 0.0015)), other: number[] = [];
    const tone = (i: number, c: number) => (c === 0 ? 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2] : data[i * 4] - data[i * 4 + 2]);
    /** The line itself is a blur of both sides. */
    const byLine = (x: number, y: number) => { for (let v = -2; v <= 2; v++) for (let u = -2; u <= 2; u++) if (inside[(y + v) * width + x + u]) return true; return false; };
    for (let y = reach; y < height - reach; y++) for (let x = reach; x < width - reach; x++) {
        const i = y * width + x;
        if (!wide[i] || inside[i] || byLine(x, y)) continue;
        for (let c = 0, differs = false; c < 2 && !differs; c++) {
            let n = 0, sum = 0, squares = 0;
            for (let v = -reach; v <= reach; v += step) for (let u = -reach; u <= reach; u += step) {
                const j = i + v * width + u;
                if (wide[j] || inside[j]) continue;
                const t = tone(j, c);
                n++; sum += t; squares += t * t;
            }
            if (n < 12) break;
            const mean = sum / n;
            differs = Math.abs(tone(i, c) - mean) > 7 + 3 * Math.sqrt(Math.max(0, squares / n - mean * mean));
            if (differs) other.push(i);
        }
    }
    for (const i of other) for (let v = -grow; v <= grow; v++) for (let u = -grow; u <= grow; u++) { const j = i + v * width + u; if (wide[j] && !inside[j]) open[j] = 1; }
    const plane = (from: ArrayLike<number>): Plane => ({ width, height, data: Float32Array.from(from) });
    return { inside: plane(inside), hidden: hidden || other.length ? plane(open) : null, cut };
}

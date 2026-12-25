/** One byte a pixel, rows top to bottom: anything but 0 is the subject. */
export interface SubjectMask {
    width: number;
    height: number;
    data: Uint8Array;
}

export interface MaskBox {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** A place where the model's outline and the reference's part. */
export interface OutlineDifference {
    /** `extra`: the model reaches past the reference. `missing`: the reference reaches past the model. */
    kind: "extra" | "missing";
    /** The farthest pixel, from the top left. */
    x: number;
    y: number;
    /** How far apart the outlines are there, in pixels. */
    distance: number;
    /** The same as a fraction of the reference subject's larger side. */
    fraction: number;
    /** Where on the subject: `top left`, `right`, `middle`. */
    where: string;
    text: string;
}

export interface MaskComparison {
    /** Intersection over union, 0 to 1. */
    overlap: number;
    /** Fractions of the reference subject's area: covered by nothing of the model, and covered by the model outside it. */
    missing: number;
    extra: number;
    reference: MaskBox | null;
    model: MaskBox | null;
    differences: OutlineDifference[];
    /** What is off about all of it: its size, its place. */
    whole: string[];
    /** What to change first, most important first: {@link whole}, then each of {@link differences}. */
    advice: string[];
}

const MAX_DIFFERENCES = 6;
/** Outlines closer than this fraction of the subject agree. */
const CLOSE = 0.01;
/** Differences closer together than this fraction of the subject are one. */
const SAME_PLACE = 0.08;

/**
 * How well a model's outline covers the reference's, and where it does not. Both masks are of one size; every pixel
 * and distance in the answer is multiplied by `scale`, for masks smaller than the picture it speaks of. What `ignore` marks
 * counts for neither side; there `reference` has to be the same as `model`, or it is measured from.
 */
export function compareMasks(reference: SubjectMask, model: SubjectMask, { scale = 1, ignore }: { scale?: number; ignore?: SubjectMask | null } = {}): MaskComparison {
    const { width, height } = reference;
    if (model.width !== width || model.height !== height) throw new Error(`The masks differ in size: ${width}x${height} and ${model.width}x${model.height}.`);
    let both = 0, either = 0, wanted = 0, drawn = 0;
    for (let i = 0; i < width * height; i++) {
        if (ignore?.data[i]) continue;
        const a = reference.data[i] !== 0, b = model.data[i] !== 0;
        if (a && b) both++;
        if (a || b) either++;
        if (a) wanted++;
        if (b) drawn++;
    }
    const boxes = { reference: scaled(maskBox(reference), scale), model: scaled(maskBox(model), scale) };
    const result: MaskComparison = {
        overlap: either === 0 ? 0 : both / either,
        missing: wanted === 0 ? 0 : (wanted - both) / wanted,
        extra: wanted === 0 ? 0 : (drawn - both) / wanted,
        ...boxes,
        differences: [],
        whole: [],
        advice: [],
    };
    if (!boxes.reference) return { ...result, advice: ["The reference mask is empty: nothing in it is marked as the subject."] };
    if (!boxes.model) return { ...result, advice: ["The model does not show in this camera's picture at all. Check the camera and which node is compared."] };

    const size = Math.max(boxes.reference.width, boxes.reference.height);
    result.differences = [
        ...farthest(model, reference, "extra", boxes.reference, size, scale),
        ...farthest(reference, model, "missing", boxes.reference, size, scale),
    ].sort((a, b) => b.distance - a.distance).slice(0, MAX_DIFFERENCES);
    result.whole = placement(boxes.reference, boxes.model, size);
    result.advice = [...result.whole, ...result.differences.map((d) => d.text)];
    if (result.advice.length === 0) result.advice.push("The outlines agree to within 1% of the subject's size.");
    return result;
}

/** The places where `of` lies farthest outside `other`, one for each bump. */
function farthest(of: SubjectMask, other: SubjectMask, kind: "extra" | "missing", box: MaskBox, size: number, scale: number): OutlineDifference[] {
    const { width } = of;
    const distances = distanceTo(other);
    for (let i = 0; i < distances.length; i++) if (of.data[i] === 0) distances[i] = 0;
    const out: OutlineDifference[] = [];
    while (out.length < MAX_DIFFERENCES) {
        let best = -1, reach = Math.max(1.5, (size / scale) * CLOSE) ** 2;
        for (let i = 0; i < distances.length; i++) if (distances[i] > reach) { reach = distances[i]; best = i; }
        if (best < 0) break;
        const x = Math.round((best % width) * scale), y = Math.round(Math.floor(best / width) * scale);
        const distance = Math.sqrt(reach) * scale;
        const where = whereIn(box, x, y);
        const share = `${distance.toFixed(0)} px, ${((distance / size) * 100).toFixed(0)}% of the subject's size`;
        out.push({
            kind, x, y, distance, fraction: distance / size, where,
            text: kind === "extra"
                ? `${capital(where)} (pixel ${x}, ${y}): the model reaches ${share}, past the reference. Trim it or move it in.`
                : `${capital(where)} (pixel ${x}, ${y}): the reference reaches ${share}, past the model. Extend the model or add what is missing.`,
        });
        clearBump(distances, width, best);
        clearNear(distances, width, best, (size / scale) * SAME_PLACE);
    }
    return out;
}

/** Drops the bump a peak belongs to, every way down from it: what rises again by more than a pixel is another place. */
function clearBump(distances: Float64Array, width: number, peak: number): void {
    const height = distances.length / width;
    const lowest = new Map([[peak, Math.sqrt(distances[peak])]]);
    const queue = [peak];
    while (queue.length > 0) {
        const i = queue.pop()!;
        const level = lowest.get(i)!;
        const x = i % width, y = Math.floor(i / width);
        for (const [j, there] of [[i - 1, x > 0], [i + 1, x < width - 1], [i - width, y > 0], [i + width, y < height - 1]] as const) {
            if (!there || distances[j] === 0) continue;
            const distance = Math.sqrt(distances[j]);
            const down = Math.min(level, distance);
            if (distance > level + 1 || down <= (lowest.get(j) ?? 0)) continue;
            lowest.set(j, down);
            queue.push(j);
        }
    }
    for (const i of lowest.keys()) distances[i] = 0;
}

/** Drops what lies within `radius` of a peak: a long even gap is one place to change, not one per wobble of its edge. */
function clearNear(distances: Float64Array, width: number, peak: number, radius: number): void {
    const px = peak % width, py = Math.floor(peak / width);
    const reach = Math.floor(radius);
    for (let y = Math.max(0, py - reach); y <= Math.min(distances.length / width - 1, py + reach); y++) {
        for (let x = Math.max(0, px - reach); x <= Math.min(width - 1, px + reach); x++) {
            if ((x - px) ** 2 + (y - py) ** 2 <= radius * radius) distances[y * width + x] = 0;
        }
    }
}

/** A model that is only out of place or out of scale is told so before its details. */
function placement(reference: MaskBox, model: MaskBox, size: number): string[] {
    const out: string[] = [];
    const wide = model.width / reference.width, tall = model.height / reference.height;
    const percent = (ratio: number) => `${Math.abs((ratio - 1) * 100).toFixed(0)}%`;
    const off = (ratio: number) => Math.abs(ratio - 1) > 0.03;
    if (off(wide) && off(tall) && Math.abs(wide - tall) < 0.03) out.push(`The whole model is ${percent((wide + tall) / 2)} too ${wide > 1 ? "large" : "small"} in the picture. Check the camera's distance or the model's scale.`);
    else {
        if (off(wide)) out.push(`The model is ${percent(wide)} too ${wide > 1 ? "wide" : "narrow"} (${model.width} px, the reference ${reference.width} px).`);
        if (off(tall)) out.push(`The model is ${percent(tall)} too ${tall > 1 ? "tall" : "short"} (${model.height} px, the reference ${reference.height} px).`);
    }
    const dx = model.x + model.width / 2 - reference.x - reference.width / 2;
    const dy = model.y + model.height / 2 - reference.y - reference.height / 2;
    const moves = [
        Math.abs(dx) > size * 0.02 && `${Math.abs(dx).toFixed(0)} px too far ${dx > 0 ? "right" : "left"}`,
        Math.abs(dy) > size * 0.02 && `${Math.abs(dy).toFixed(0)} px too ${dy > 0 ? "low" : "high"}`,
    ].filter(Boolean);
    if (moves.length > 0) out.push(`Its middle sits ${moves.join(" and ")}.`);
    return out;
}

function whereIn(box: MaskBox, x: number, y: number): string {
    const third = (v: number, start: number, size: number, names: [string, string, string]) => names[v < start + size / 3 ? 0 : v < start + (size * 2) / 3 ? 1 : 2];
    const row = third(y, box.y, box.height, ["top", "", "bottom"]);
    const column = third(x, box.x, box.width, ["left", "", "right"]);
    return [row, column].filter(Boolean).join(" ") || "middle";
}

const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

function scaled(box: MaskBox | null, scale: number): MaskBox | null {
    return box && { x: Math.round(box.x * scale), y: Math.round(box.y * scale), width: Math.round(box.width * scale), height: Math.round(box.height * scale) };
}

export function maskBox({ width, height, data }: SubjectMask): MaskBox | null {
    let x0 = width, y0 = height, x1 = -1, y1 = -1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (data[y * width + x] === 0) continue;
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
        }
    }
    return x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/** Squared distance from every pixel to the nearest one in `mask` (Felzenszwalb and Huttenlocher), exact. */
function distanceTo(mask: SubjectMask): Float64Array {
    const { width, height } = mask;
    const far = (width + height) ** 2;
    const out = Float64Array.from(mask.data, (v) => (v === 0 ? far : 0));
    const line = (start: number, step: number, n: number) => {
        const f = new Float64Array(n);
        for (let i = 0; i < n; i++) f[i] = out[start + i * step];
        const at = new Int32Array(n), edge = new Float64Array(n + 1);
        let k = 0;
        edge[0] = -Infinity;
        edge[1] = Infinity;
        for (let q = 1; q < n; q++) {
            let s: number;
            for (;;) {
                const v = at[k];
                s = (f[q] + q * q - f[v] - v * v) / (2 * (q - v));
                if (s > edge[k]) break;
                k--;
            }
            at[++k] = q;
            edge[k] = s;
            edge[k + 1] = Infinity;
        }
        k = 0;
        for (let q = 0; q < n; q++) {
            while (edge[k + 1] < q) k++;
            out[start + q * step] = (q - at[k]) ** 2 + f[at[k]];
        }
    };
    for (let x = 0; x < width; x++) line(x, width, height);
    for (let y = 0; y < height; y++) line(y * width, 1, width);
    return out;
}

/** What the `parts` and `normals` looks drew, as RGBA on black or on nothing. */
export interface OutlinePictures {
    width: number;
    height: number;
    parts: Uint8Array;
    normals: Uint8Array;
}

/** `outline[i]` is 2 on the subject's outer edge, 1 where one part meets another or a surface turns sharply, else 0; `mask` is where anything drew. */
export function outlineOf({ width, height, parts, normals }: OutlinePictures): { outline: Uint8Array; mask: SubjectMask } {
    // Every part's colour is more than half blue, so a pixel at an edge counts where about half of it is covered.
    const inside = (i: number) => parts[i * 4 + 2] > 96;
    const outline = new Uint8Array(width * height);
    const mask = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            if (!inside(i)) continue;
            mask[i] = 1;
            for (const [j, there] of [[i + 1, x < width - 1], [i + width, y < height - 1], [i - 1, x > 0], [i - width, y > 0]] as const) {
                if (!there) continue;
                if (!inside(j)) { outline[i] = 2; break; }
                if (outline[i] === 0 && j > i && (apart(parts, i, j) > 12 || apart(normals, i, j) > 90)) outline[i] = 1;
            }
        }
    }
    return { outline, mask: { width, height, data: mask } };
}

function apart(data: Uint8Array, i: number, j: number): number {
    return Math.abs(data[i * 4] - data[j * 4]) + Math.abs(data[i * 4 + 1] - data[j * 4 + 1]) + Math.abs(data[i * 4 + 2] - data[j * 4 + 2]);
}

/** A picture as a mask: by its alpha when any of it is see-through, else by brightness (white is the subject). */
export function maskFromPixels(width: number, height: number, rgba: Uint8Array): SubjectMask {
    const data = new Uint8Array(width * height);
    let clear = false;
    for (let i = 3; i < rgba.length && !clear; i += 4) clear = rgba[i] < 128;
    for (let i = 0; i < data.length; i++) {
        const k = i * 4;
        data[i] = clear ? Number(rgba[k + 3] >= 128) : Number(rgba[k] * 0.299 + rgba[k + 1] * 0.587 + rgba[k + 2] * 0.114 >= 128);
    }
    return { width, height, data };
}

/** The inside of closed lines, each a list of `[x, y]` pixels: a subject's outline traced by eye. A line inside another cuts a hole. */
export function maskFromOutline(width: number, height: number, rings: readonly (readonly (readonly [number, number])[])[]): SubjectMask {
    const data = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
        const at = y + 0.5;
        const crossings: number[] = [];
        for (const ring of rings) {
            ring.forEach(([bx, by], i) => {
                const [ax, ay] = ring[(i || ring.length) - 1];
                if (ay <= at !== by <= at) crossings.push(ax + ((at - ay) / (by - ay)) * (bx - ax));
            });
        }
        crossings.sort((a, b) => a - b);
        for (let i = 0; i + 1 < crossings.length; i += 2) {
            const from = Math.max(0, Math.round(crossings[i])), to = Math.min(width, Math.round(crossings[i + 1]));
            if (to > from) data.fill(1, y * width + from, y * width + to);
        }
    }
    return { width, height, data };
}

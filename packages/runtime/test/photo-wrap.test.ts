import { WRAP_MAP, WRAP_TILE, wrapNumberRead } from "@motionscript/core";
import { describe, expect, it } from "vitest";
import { colourGlb } from "../src/photo-wrap/glb";
import { eachPixel, faceNormal } from "../src/photo-wrap/raster";
import type { WrapPhoto } from "../src/photo-wrap/look";
import { facesOf, layOut } from "../src/photo-wrap/layout";
import { surfaceOf, type WrapPiece } from "../src/photo-wrap/surface";
import { unwrap } from "../src/photo-wrap/unwrap";
import { evenGrain } from "../src/photo-wrap/grain";
import { wrapPhotos, type Wrap, type WrapOptions } from "../src/photo-wrap/wrap";
import { viewOf } from "../src/stage3d/photo-view";

type V3 = [number, number, number];
const SIZE = { width: 420, height: 420 }, IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as unknown as WrapPiece["world"];

/** A ball with dents, 1 in radius. */
const form = (() => {
    const position: number[] = [], normal: number[] = [], index: number[] = [], wide = 96, high = 64;
    const point = (i: number, j: number): V3 => {
        const a = (i / wide) * 2 * Math.PI, e = (j / high - 0.5) * Math.PI, r = 1 + 0.06 * Math.sin(3 * a) * Math.cos(e) ** 2;
        return [r * Math.cos(e) * Math.sin(a), r * Math.sin(e), r * Math.cos(e) * Math.cos(a)];
    };
    for (let j = 0; j <= high; j++) for (let i = 0; i < wide; i++) {
        const p = point(i, j), n = faceNormal([...p, ...point(i + 0.01, Math.min(j, high - 0.01)), ...point(i, Math.min(j + 0.01, high))], 0, 1, 2), l = Math.hypot(...n);
        position.push(...p);
        normal.push(...(l > 1e-9 ? n.map((v) => v / l) : [0, Math.sign(p[1]), 0]));
    }
    for (let j = 0; j < high; j++) for (let i = 0; i < wide; i++) {
        const a = j * wide + i, b = j * wide + ((i + 1) % wide), c = a + wide, d = b + wide;
        if (j > 0) index.push(a, b, d);
        if (j < high - 1) index.push(a, d, c);
    }
    return { position, normal, index };
})();

/** Its paint, linear: two broad colours that run into each other, and fine rings. */
const paint = ([x, y]: V3): V3 => {
    const t = 0.5 + 0.5 * Math.sin(2 * y + x), ring = 1 + 0.25 * Math.sin(y * 40);
    return [(0.45 - 0.15 * t) * ring, (0.3 + 0.05 * t) * ring, (0.18 + 0.1 * t) * ring];
};
const srgb = (c: number) => Math.round(255 * Math.min(1, c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
const linear = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);

const SUN: V3 = [0.48, 0.8, 0.36];
interface Shot { lit?: boolean; turned?: boolean; /** The light is a lamp this near, and not a sun. */ near?: number; gain?: number; before?: boolean; hide?: boolean; /** A shadow over a square of it; a softer one, all round what stands before it. */ shade?: boolean; dusk?: boolean }

function photo(orbit: number, { lit = false, turned = false, near, gain = 1, before = false, hide = false, shade = false, dusk = false }: Shot = {}): WrapPhoto {
    const view = viewOf({ camera: { type: "perspective", fov: 30, target: { x: 0, y: 0, z: 0 }, orbit, elevation: 12, distance: 5 } }, SIZE), { width, height } = SIZE;
    const data = new Uint8Array(width * height * 4).fill(255), mask = new Uint8Array(width * height), depth = new Float32Array(width * height).fill(Infinity), { position, normal, index } = form;
    const seen = (v: number) => {
        const d = [0, 1, 2].map((k) => position[v * 3 + k] - view.eye[k]), along = (axis: readonly number[]) => d[0] * axis[0] + d[1] * axis[1] + d[2] * axis[2], deep = along(view.forward), k = view.perUnit(deep);
        return [width / 2 + along(view.right) * k, height / 2 - along(view.up) * k, deep];
    };
    const a = (orbit * Math.PI) / 180, sun: V3 = turned ? [SUN[0] * Math.cos(a) + SUN[2] * Math.sin(a), SUN[1], SUN[2] * Math.cos(a) - SUN[0] * Math.sin(a)] : SUN;
    for (let t = 0; t < index.length; t += 3) {
        const v = [index[t], index[t + 1], index[t + 2]], [p, q, r] = v.map(seen);
        eachPixel(p[0], p[1], q[0], q[1], r[0], r[1], 0, 0, width, height, (x, y, b, c) => {
            const d = p[2] + (q[2] - p[2]) * b + (r[2] - p[2]) * c, i = y * width + x;
            if (d >= depth[i]) return;
            depth[i] = d;
            mask[i] = 1;
            const at = (from: number[]) => [0, 1, 2].map((k) => from[v[0] * 3 + k] * (1 - b - c) + from[v[1] * 3 + k] * b + from[v[2] * 3 + k] * c) as V3, n = at(normal);
            const to = near ? at(position).map((v, k) => (sun[k] * near) / Math.hypot(...sun) - v) : sun, far = near ? Math.hypot(...to) : 1, falls = near ? near ** 2 / far ** 3 : 1;
            const light = lit ? 0.35 + 1.1 * Math.max(0, n[0] * to[0] + n[1] * to[1] + n[2] * to[2]) * falls : 1;
            const dim = (shade && x > 150 && x < 270 && y > 150 && y < 270 ? 0.35 : 1) * (dusk ? 1 - 0.4 * Math.exp(-(((x - 215) / 90) ** 2) - ((y - 215) / 90) ** 2) : 1);
            paint(at(position)).forEach((v, k) => { data[i * 4 + k] = srgb(v * light * gain * dim); });
        });
    }
    // Something red and square in front of it.
    const hidden = new Uint8Array(width * height);
    if (before) for (let y = 180; y < 250; y++) for (let x = 180; x < 250; x++) { data.set([255, 0, 0], (y * width + x) * 4); hidden[y * width + x] = 1; }
    return { name: `at ${orbit}`, picture: { ...SIZE, data }, view, mask: { ...SIZE, data: mask }, hidden: hide ? { ...SIZE, data: hidden } : null };
}

/** What the shader of `Mat.wrapped` finds at a place that faces `n`. */
function looked({ color, map }: NonNullable<Wrap["tiled"]>, p: V3, n: V3): V3 | null {
    const entry = (i: number) => [0, 1, 2].map((k) => map.data[i * 4 + k]) as V3, number = (i: number) => wrapNumberRead(entry(i)), { rim, inner, size: tile } = WRAP_TILE;
    const origin = [number(0), number(1), number(2)], cell = number(3), size = entry(4), base = entry(5).reduce((sum, v) => sum * 256 + v, 0);
    for (const axis of [0, 1, 2].sort((a, b) => Math.abs(n[b]) - Math.abs(n[a]))) {
        const q = p.map((v, k) => (v - origin[k]) / cell), c = q.map((v, k) => Math.min(size[k] - 1, Math.max(0, Math.floor(v))));
        const [x, y, on] = entry(base + (((axis * 2 + (n[axis] > 0 ? 0 : 1)) * size[2] + c[2]) * size[1] + c[1]) * size[0] + c[0]);
        if (!on) continue;
        const f = q.map((v, k) => v - c[k]), [u, v] = axis === 0 ? [f[2], f[1]] : axis === 1 ? [f[0], f[2]] : [f[0], f[1]];
        const i = (Math.floor(y * tile + rim + v * inner) * color.width + Math.floor(x * tile + rim + u * inner)) * 4;
        return [0, 1, 2].map((k) => linear(color.data[i + k])) as V3;
    }
    return null;
}

const wrapOf = (photos: WrapPhoto[], options: Partial<WrapOptions> = {}, piece: Partial<WrapPiece> = {}) => wrapPhotos({ pieces: [{ name: "ball", ...form, world: IDENTITY, ...piece }], photos, light: 0, ...options });
const ROUND = [0, 90, 180, 270];

/** Beyond, the photos look along the surface, and its rings are made up. */
const STEEP = 0.65;

/** How far the logarithms of the wrapped colour are from the paint's, less what all are off by: by each vertex `wanted`, sorted. */
function offBy(wrap: Wrap, wanted: (p: V3) => boolean = () => true): number[] {
    const offs: number[] = [];
    for (let v = 0; v < form.position.length; v += 21) {
        const p = form.position.slice(v, v + 3) as V3, n = form.normal.slice(v, v + 3) as V3;
        if (!wanted(p) || Math.abs(p[1]) > STEEP) continue;
        const got = looked(wrap.tiled!, p, n);
        offs.push(got ? Math.log(Math.max(got[1], 1e-3) / paint(p)[1]) : 9);
    }
    const middle = [...offs].sort((a, b) => a - b)[offs.length >> 1];
    return offs.map((v) => Math.abs(v - middle)).sort((a, b) => a - b);
}
const at = (list: number[], share: number) => list[Math.floor((list.length - 1) * share)];

describe("wrapPhotos", { timeout: 60_000 }, () => {
    it("gives every spot the colour the photos show there, found again as the material looks it up", () => {
        const wrap = wrapOf(ROUND.map((orbit) => photo(orbit))), offs = offBy(wrap);
        expect(at(offs, 0.5)).toBeLessThan(0.04);
        expect(at(offs, 0.97)).toBeLessThan(0.2);
        expect(wrap.unseen).toBeLessThan(0.2);
        expect(WRAP_MAP.width).toBe(wrap.tiled!.map.width);
    });

    it("evens out photos that are brighter than the others", () => {
        const wrap = wrapOf(ROUND.map((orbit, i) => photo(orbit, { gain: i === 1 ? 1.5 : 1 }))), [first, second] = wrap.gains;
        expect(first.gain[1] / second.gain[1]).toBeGreaterThan(1.4);
        expect(first.gain[1] / second.gain[1]).toBeLessThan(1.6);
        expect(at(offBy(wrap), 0.9)).toBeLessThan(0.15);
    });

    it("fills what no photo shows from what is around it, and says how much that is", () => {
        const wrap = wrapOf([photo(0)]), back = offBy(wrap, (p) => p[2] < -0.3);
        expect(wrap.unseen).toBeGreaterThan(0.5);
        expect(wrap.unseen).toBeLessThan(0.75);
        expect(wrap.blind[2]).toBeLessThan(-0.8);
        expect(at(back, 1)).toBeLessThan(0.8);
    });

    it("keeps what stands before the model off it where the photo says so", () => {
        const front = (p: V3) => p[2] > 0.85, red = (hide: boolean) => at(offBy(wrapOf([photo(0, { before: true, hide }), photo(60)]), front), 0.9);
        expect(red(false)).toBeGreaterThan(1);
        expect(red(true)).toBeLessThan(0.3);
    });

    it("goes on without an edge where another photo has something in front", () => {
        const wrap = wrapOf([photo(0, { before: true, hide: true, dusk: true }), photo(25)]);
        // Along the middle, from beside the square into it.
        const line = Array.from({ length: 60 }, (_, i) => {
            const v = form.position.length / 3 / 96, x = -0.6 + i * 0.02, at = [...Array(Math.floor(v) * 96).keys()].reduce((best, w) => {
                const off = (q: number) => Math.hypot(form.position[q * 3] - x, form.position[q * 3 + 1] - 0.1, form.position[q * 3 + 2] < 0 ? 9 : 0);
                return off(w) < off(best) ? w : best;
            }, 0), p = form.position.slice(at * 3, at * 3 + 3) as V3;
            return Math.log(looked(wrap.tiled!, p, form.normal.slice(at * 3, at * 3 + 3) as V3)![1] / paint(p)[1]);
        });
        // 0.25 where the photos only stop there, and most of what is left is the soft shade of the first.
        expect(Math.max(...line.slice(4).map((v, i) => Math.abs(v - line[i])))).toBeLessThan(0.19);
    });

    it("tells a shadow from something that stands in front", () => {
        const shadow = wrapOf([photo(0, { shade: true }), photo(30)]), thing = wrapOf([photo(0, { before: true }), photo(30)]);
        expect(shadow.shaded.share).toBeGreaterThan(0.05);
        expect(shadow.shaded.on).toEqual(["ball"]);
        expect(shadow.disputed.share).toBeLessThan(shadow.shaded.share / 5);
        expect(thing.disputed.share).toBeGreaterThan(0.02);
        expect(thing.shaded.share).toBeLessThan(thing.disputed.share / 5);
    });

    it("takes the light out, and tells a thing turned before the camera from a camera that went round it", () => {
        const shot = (options: Shot) => [0, 45, 90, 180, 270].map((orbit) => photo(orbit, { lit: true, ...options }));
        const stood = shot({}), left = at(offBy(wrapOf(stood)), 0.8), out = wrapOf(stood, { light: undefined });
        expect(out.light).toMatchObject({ taken: 1, each: false });
        expect(at(offBy(out), 0.8)).toBeLessThan(left * 0.45);
        const turned = wrapOf(shot({ turned: true }), { light: undefined });
        expect(turned.light!.each).toBe(true);
        expect(at(offBy(turned), 0.8)).toBeLessThan(left * 0.55);
    });

    it("finds lamps that stand near a thing turned before the camera", () => {
        const turned = [0, 45, 90, 180, 270].map((orbit) => photo(orbit, { lit: true, turned: true, near: 2.4 })), out = wrapOf(turned, { light: undefined });
        expect(out.light).toMatchObject({ taken: 1, each: true });
        // As far as the sun, the same lamps leave 0.115.
        expect(at(offBy(out), 0.8)).toBeLessThan(0.105);
    });

    it("paints into places of the mesh's own, and not where two spots share one", () => {
        const { uv, index, from } = unwrap(form.position, form.normal, form.index, { size: 1024 }), of = (list: number[]) => [...from].flatMap((v) => list.slice(v * 3, v * 3 + 3));
        const piece = { position: of(form.position), normal: of(form.normal), index, uv }, wrap = wrapOf(ROUND.map((orbit) => photo(orbit)), {}, piece);
        expect(wrap.tiled).toBeNull();
        const { color } = wrap.flat.get(0)![0], offs: number[] = [];
        for (let v = 0; v < from.length; v += 7) {
            const i = (Math.floor(uv[v * 2 + 1] * color.height) * color.width + Math.floor(uv[v * 2] * color.width)) * 4, p = piece.position.slice(v * 3, v * 3 + 3) as V3;
            if (Math.abs(p[1]) < STEEP) offs.push(Math.abs(Math.log(linear(color.data[i + 1]) / paint(p)[1])));
        }
        expect(at(offs.sort((a, b) => a - b), 0.95)).toBeLessThan(0.2);
        const twice = wrapOf([photo(0)], {}, { ...piece, uv: uv.map((v) => (v * 2) % 1) });
        expect(twice.flat.size).toBe(0);
        expect(twice.tiled).not.toBeNull();
    });
});

describe("surfaceOf", () => {
    it("cuts large flat sides, so that light and shade have places to differ", () => {
        const { at, index, kind, size } = surfaceOf([{ name: "wall", position: [0, 0, 0, 4, 0, 0, 4, 3, 0, 0, 3, 0], index: [0, 1, 2, 0, 2, 3], world: IDENTITY }]);
        let area = 0, longest = 0;
        for (let t = 0; t < index.length; t += 3) {
            const v = [index[t], index[t + 1], index[t + 2]];
            area += Math.hypot(...faceNormal(at, v[0], v[1], v[2])) / 2;
            v.forEach((a, i) => { const b = v[(i + 1) % 3]; longest = Math.max(longest, Math.hypot(at[a * 3] - at[b * 3], at[a * 3 + 1] - at[b * 3 + 1])); });
        }
        expect(longest).toBeLessThanOrEqual(size / 160 + 1e-6);
        expect(kind).toHaveLength(index.length / 3);
        expect(area).toBeCloseTo(12, 3);
    });
});

describe("layOut", () => {
    it("never puts what stands before a wall into the wall's tile, wherever the borders of the cells lie", () => {
        const plate = (x0: number, x1: number, high: number, z: number) => [x0, 0, z, x1, 0, z, x1, high, z, x0, high, z];
        for (const far of [1.4, 1.5, 1.6, 1.7]) {
            const surface = surfaceOf([{ name: "house", position: [...plate(-3, 6, 4, 0), ...plate(1.1, 1.25, 3, far)], index: [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7], parts: [{ name: "wall", start: 0, count: 6 }, { name: "post", start: 6, count: 6 }], world: IDENTITY }]);
            const faces = { triangle: new Int32Array(WRAP_TILE.size ** 2), b: new Float32Array(WRAP_TILE.size ** 2), c: new Float32Array(WRAP_TILE.size ** 2) }, layout = layOut(surface, 0.0108, 4096)!;
            for (const tile of layout.tiles) {
                facesOf(surface, layout, tile, faces);
                const inIt = new Set([...faces.triangle].filter((t) => t >= 0).map((t) => surface.kind[t]));
                expect(inIt.size, `a post ${far} before it`).toBeLessThan(2);
            }
        }
    });
});

describe("colourGlb", () => {
    const glb = (json: object, bin: Uint8Array) => {
        const text = new TextEncoder().encode(JSON.stringify(json).padEnd(Math.ceil(JSON.stringify(json).length / 4) * 4)), out = new Uint8Array(28 + text.length + bin.length), view = new DataView(out.buffer);
        [0x46546c67, 2, out.length, text.length, 0x4e4f534a].forEach((v, i) => view.setUint32(i * 4, v, true));
        out.set(text, 20);
        [bin.length, 0x004e4942].forEach((v, i) => view.setUint32(20 + text.length + i * 4, v, true));
        out.set(bin, 28 + text.length);
        return out;
    };
    const read = (file: Uint8Array) => {
        const view = new DataView(file.buffer, file.byteOffset), length = view.getUint32(12, true);
        expect(view.getUint32(8, true)).toBe(file.length);
        expect(length % 4).toBe(0);
        return { json: JSON.parse(new TextDecoder().decode(file.subarray(20, 20 + length))), bin: file.subarray(28 + length) };
    };
    const file = glb({
        asset: { version: "2.0" }, buffers: [{ byteLength: 8 }], bufferViews: [{ buffer: 0, byteLength: 8 }], images: [{ bufferView: 0, mimeType: "image/png" }], textures: [{ source: 0 }],
        nodes: [{ name: "stone", mesh: 0 }, { name: "copy", mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0, COLOR_0: 1, TEXCOORD_0: 2 }, material: 0 }] }],
        materials: [{ normalTexture: { index: 0 }, pbrMetallicRoughness: { baseColorFactor: [0.2, 0.2, 0.2, 1], roughnessFactor: 0.6 } }],
    }, Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]));

    it("puts a picture on the part of that name, and keeps its normal picture and all else", () => {
        const photo = Uint8Array.from([0xff, 0xd8, 9, 9, 9]), { json, bin } = read(colourGlb(file, new Map([["stone", photo]])));
        const [stone, copy] = json.nodes.map((node: { mesh: number }) => json.meshes[node.mesh].primitives[0]), material = json.materials[stone.material];
        expect(copy).toEqual({ attributes: { POSITION: 0, COLOR_0: 1, TEXCOORD_0: 2 }, material: 0 });
        expect(stone.attributes).toEqual({ POSITION: 0, TEXCOORD_0: 2 });
        expect(material).toMatchObject({ normalTexture: { index: 0 }, pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], roughnessFactor: 0.6, metallicFactor: 0 } });
        const image = json.images[json.textures[material.pbrMetallicRoughness.baseColorTexture.index].source], at = json.bufferViews[image.bufferView];
        expect(image.mimeType).toBe("image/jpeg");
        expect([...bin.subarray(at.byteOffset, at.byteOffset + at.byteLength)]).toEqual([...photo]);
        expect([...bin.subarray(0, 8)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        expect(json.buffers[0].byteLength).toBe(bin.length);
    });

    it("tells meshes of one name apart by their keys", () => {
        const [a, b] = [Uint8Array.from([0xff, 0xd8, 1]), Uint8Array.from([0xff, 0xd8, 2])], { json } = read(colourGlb(file, new Map([["review:mesh:0:0", a], ["review:mesh:1:0", b]])));
        const pictures = json.nodes.map((node: { mesh: number }) => json.materials[json.meshes[node.mesh].primitives[0].material].pbrMetallicRoughness.baseColorTexture.index);
        expect(new Set(pictures).size).toBe(2);
        const one = read(colourGlb(file, new Map([["review:mesh:0:0", a], ["review:mesh:1:0", a]]))).json;
        expect(one.images).toHaveLength(2);
    });

    it("refuses a part it does not have, and what is no .glb", () => {
        expect(() => colourGlb(file, new Map([["wood", new Uint8Array(4)]]))).toThrow('"wood"');
        expect(() => colourGlb(new TextEncoder().encode('{ "asset": { "version": "2.0" } }'), new Map())).toThrow(".glb");
    });
});

describe("evenGrain", () => {
    it("keeps cracks that are everywhere, and lets go of the one crease", () => {
        const size = 128, bark = new Float32Array(size * size * 3), marble = new Float32Array(size * size * 3);
        for (let i = 0; i < size * size; i++) for (let c = 0; c < 3; c++) {
            const x = i % size, y = Math.floor(i / size);
            bark[i * 3 + c] = 0.4 * Math.sin((x * Math.PI) / 6);
            marble[i * 3 + c] = 0.03 * Math.sin(x * 2.1) * Math.sin(y * 1.7) - 0.4 * Math.exp(-(((y - 64) / 5) ** 2));
        }
        const least = (data: Float32Array) => data.reduce((a, b) => Math.min(a, b), 0);
        expect(least(evenGrain({ size, data: bark }).data)).toBeLessThan(-0.3);
        expect(least(evenGrain({ size, data: marble }).data)).toBeGreaterThan(-0.12);
    });
});

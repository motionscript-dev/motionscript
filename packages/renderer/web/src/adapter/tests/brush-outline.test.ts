import { describe, expect, it } from "vitest";
import { Graphics2D, strokeOps, type StrokeProp, type StrokeResolved } from "@motionscript/core";
import { type Node, type PathData, pathBounds } from "../../doc";
import { artOf, bendArt, scatterCopies, tiling } from "../brush/art";
import { canonical } from "../brush/cache";
import { noise } from "../brush/noise";
import { nibOutline } from "../brush/nib";
import { bandOutline } from "../brush/outline";
import { roughSpines } from "../brush/rough";
import { contoursOf, spines, stretches, wholeSpine } from "../brush/spine";
import { WgpuRenderContext } from "../context";
import { signedArea } from "../path-measure";
import { parseSvgPath } from "../svg-path";

const stroke = (prop: StrokeProp): StrokeResolved => strokeOps.resolve({ weight: 10, fill: "red", ...prop })[0];
const line = parseSvgPath("M 0 0 H 100");
const corner = parseSvgPath("M 0 0 H 100 V 100");
const square = parseSvgPath("M 0 0 H 100 V 100 H 0 Z");
const circle = parseSvgPath("M 100 0 A 100 100 0 0 1 -100 0 A 100 100 0 0 1 100 0 Z");
const wave = parseSvgPath("M 0 0 C 60 -120 120 120 200 0 S 320 60 400 0");

const options = { weight: 10, scale: 1 };
const band = (path: PathData, prop: StrokeProp, range?: { start: number; end: number }) =>
    bandOutline(spines(path, stroke(prop), { ...options, range }), stroke(prop), 1);

describe("spine", () => {
    it("trims without moving the points in between", () => {
        const st = stroke({ profile: "taper" });
        const whole = spines(wave, st, options)[0].points;
        const part = spines(wave, st, { ...options, range: { start: 0.25, end: 0.6 } })[0];
        expect([part.head, part.tail]).toEqual([false, false]);
        for (const p of part.points.slice(1, -1)) expect(whole).toContain(p);
        expect(part.points[0].along).toBeCloseTo(0.25);
        expect(part.points[part.points.length - 1].along).toBeCloseTo(0.6);
    });

    it("cuts dashes out and keeps dots a cap can draw", () => {
        const dashed = spines(line, stroke({ dash: [20, 20], cap: "butt" }), options);
        expect(dashed.length).toBeGreaterThan(1);
        for (const s of dashed) expect(s.points[s.points.length - 1].d).toBeGreaterThan(s.points[0].d);
        const dots = { dash: [0, 20] };
        expect(spines(line, stroke({ ...dots, cap: "round" }), options).length).toBeGreaterThan(4);
        expect(spines(line, stroke({ ...dots, cap: "butt" }), options)).toEqual([]);
    });

    it("repeats a corner's point facing each way, and gives a slight turn one point facing between", () => {
        const points = spines(corner, stroke({}), options)[0].points;
        const at = points.findIndex((p) => p.corner);
        expect(points[at].d).toBeCloseTo(points[at - 1].d);
        expect([points[at - 1].tx, points[at - 1].ty, points[at].tx, points[at].ty]).toEqual([1, 0, 0, 1]);
        const slight = spines(parseSvgPath("M 0 0 L 100 0 L 200 20"), stroke({}), options)[0].points;
        const joint = slight.find((p) => Math.abs(p.d - 100) < 1e-6)!;
        expect(slight.some((p) => p.corner)).toBe(false);
        expect(Math.atan2(joint.ty, joint.tx)).toBeCloseTo(Math.atan2(20, 100) / 2);
    });

    it("says a contour is closed only where all of it is drawn", () => {
        expect(spines(circle, stroke({}), options)[0].closed).toBe(true);
        expect(spines(circle, stroke({}), { ...options, range: { start: 0, end: 0.5 } })[0].closed).toBe(false);
    });

    it("samples a path once per stroke", () => {
        expect(spines(wave, stroke({ profile: "leaf" }), options)[0].points).toBe(spines(wave, stroke({ profile: "leaf" }), options)[0].points);
    });
});

describe("band outline", () => {
    it("covers what the plain stroke does", () => {
        expect(signedArea(band(line, { profile: [1] }))).toBeCloseTo(1000, 1);
        expect(signedArea(band(line, { profile: [1], cap: "square" }))).toBeCloseTo(1100, 1);
        expect(Math.abs(signedArea(band(line, { profile: [1], cap: "round" })) - 1000 - Math.PI * 25)).toBeLessThan(1);
        const ring = 2 * Math.PI * 100 * 10;
        expect(Math.abs(signedArea(band(circle, { profile: [1] })) / ring - 1)).toBeLessThan(1e-3);
    });

    it("joins corners as asked, the miter up to its limit", () => {
        expect(pathBounds(band(corner, { profile: [1], join: "miter" }))[2]).toBeCloseTo(105);
        const beyond = (prop: StrokeProp) => {
            const { points } = band(corner, { profile: [1], ...prop });
            let most = 0;
            for (let i = 0; i < points.length; i += 2) most = Math.max(most, points[i] - points[i + 1]);
            return (most - 100) / Math.SQRT2;
        };
        expect(beyond({ join: "miter" })).toBeCloseTo(5 * Math.SQRT2, 1);
        expect(beyond({ join: "miter", miterLimit: 1.2 })).toBeCloseTo(5 / Math.SQRT2, 1);
        expect(beyond({ join: "bevel" })).toBeCloseTo(5 / Math.SQRT2, 1);
        expect(beyond({ join: "round" })).toBeCloseTo(5, 1);
    });

    it("closes with no seam: the start's corner is joined like the rest", () => {
        const [x0, y0, x1, y1] = pathBounds(band(square, { profile: [1], join: "miter" }));
        expect([x0, y0, x1, y1].map((v) => Math.round(v))).toEqual([-5, -5, 105, 105]);
    });

    it("follows the profile on each side of the path", () => {
        const [, y0, , y1] = pathBounds(band(line, { profile: [{ at: 0, width: [0.2, 1] }, { at: 1, width: [0.2, 1] }] }));
        expect([y0, y1]).toEqual([expect.closeTo(-2), expect.closeTo(10)]);
        expect(signedArea(band(line, { profile: [0, 1] }))).toBeCloseTo(500, 0);
    });

    it("winds every piece alike, however tight the bend", () => {
        const path = band(parseSvgPath("M 0 0 C 40 0 40 6 0 6"), { profile: [2] });
        let k = 0;
        for (const contour of splitContours(path)) {
            expect(signedArea(contour)).toBeGreaterThan(-1e-6);
            k++;
        }
        expect(k).toBeGreaterThan(1);
    });
});

function splitContours({ verbs, points }: PathData): PathData[] {
    const out: { verbs: number[]; points: number[] }[] = [];
    let k = 0;
    for (const v of verbs) {
        if (v === 0) out.push({ verbs: [], points: [] });
        const cur = out[out.length - 1];
        cur.verbs.push(v);
        if (v <= 1) cur.points.push(points[k++], points[k++]);
    }
    return out.map((c) => ({ verbs: Uint8Array.from(c.verbs), points: Float32Array.from(c.points) }));
}

describe("nib", () => {
    const nib = (path: PathData, angle: number) => nibOutline(spines(path, stroke({}), options), { type: "nib", angle, ratio: 0.2 }, 1);

    it("is as wide as the tip seen along the path", () => {
        const height = (angle: number) => {
            const [, y0, , y1] = pathBounds(nib(line, angle));
            return y1 - y0;
        };
        expect(height(0)).toBeCloseTo(2, 1);
        expect(height(90)).toBeCloseTo(10, 1);
        expect(height(40)).toBeCloseTo(2 * Math.hypot(5 * Math.sin((40 * Math.PI) / 180), Math.cos((40 * Math.PI) / 180)), 1);
    });

    it("leans counter-clockwise on screen: the right end of the tip is up", () => {
        const { points } = nib(parseSvgPath("M 0 0 H 0.01"), 45);
        let x = -Infinity, y = 0;
        for (let i = 0; i < points.length; i += 2) if (points[i] > x) [x, y] = [points[i], points[i + 1]];
        expect(x).toBeGreaterThan(3);
        expect(y).toBeLessThan(-3);
    });
});

describe("rough", () => {
    const brush = { type: "rough" as const, amplitude: 4, wavelength: 20, passes: 2, seed: 3, boil: 0 };
    const rough = (path: PathData, seed: number, range?: { start: number; end: number }) => {
        const st = stroke({});
        return roughSpines(stretches(path, st, range), spines(path, st, { ...options, range }), brush, seed, 1);
    };

    it("strays no farther than its amplitude, differently for each pass and seed", () => {
        const [a, b] = rough(line, 3);
        for (const s of [a, b]) for (const p of s.points) expect(Math.abs(p.y)).toBeLessThan(4 * 1.5);
        expect(a.points.map((p) => p.y)).not.toEqual(b.points.map((p) => p.y));
        expect(rough(line, 4)[0].points.map((p) => p.y)).not.toEqual(a.points.map((p) => p.y));
    });

    it("stays put as the path is trimmed", () => {
        for (const path of [wave, circle]) {
            const whole = new Map(rough(path, 3)[0].points.map((p) => [p.d, p]));
            const part = rough(path, 3, { start: 0, end: 0.5 })[0].points;
            const kept = part.slice(0, -1).filter((p) => whole.has(p.d));
            expect(kept.length).toBeGreaterThan(part.length / 2);
            for (const p of kept) expect(Math.hypot(p.x - whole.get(p.d)!.x, p.y - whole.get(p.d)!.y)).toBeLessThan(0.05);
        }
    });

    it("keeps a closed contour closed", () => {
        for (const path of [circle, square]) {
            const { points } = rough(path, 3)[0];
            const last = points[points.length - 1];
            expect(Math.hypot(points[0].x - last.x, points[0].y - last.y)).toBeLessThan(1e-9);
        }
        expect(noise(1, 0, 0, 6)).toBeCloseTo(noise(1, 0, 6, 6));
    });
});

describe("artwork", () => {
    const shape = [{ data: "M 0 0 H 20 V 10 H 0 Z", fill: null }];
    const art = artOf(shape)!;
    const bend = (path: PathData, brush: Parameters<typeof bendArt>[2], range?: { start: number; end: number }, over = shape) =>
        bendArt(artOf(over)!, over, brush, stretches(path, stroke({}), range), (c) => wholeSpine(c, stroke({}), options), 10);
    const stretchBrush = { type: "stretch" as const, shape, src: "", tint: false, reverse: false };
    const pattern = (gap: number) => ({ type: "pattern" as const, shape, src: "", tint: false, gap });

    it("is parsed once", () => {
        expect(artOf([{ data: shape[0].data, fill: null }])).toBe(art);
    });

    it("stretches over the whole contour, as high as the stroke is wide, its up to the left", () => {
        const [draw] = bend(line, stretchBrush);
        expect(pathBounds(draw.path)).toEqual([0, -5, 100, 5]);
        const half = [{ data: "M 0 0 H 20 L 20 10 Z", fill: null }];
        const ys = (reverse: boolean) => {
            const { points } = bend(line, { ...stretchBrush, shape: half, reverse }, { start: 0.9, end: 1 }, half)[0].path;
            return points.filter((_, i) => i % 2 === 1);
        };
        expect(Math.min(...ys(false))).toBeCloseTo(-5);
        expect(Math.max(...ys(false))).toBeCloseTo(5);
        expect(Math.max(...ys(true)) - Math.min(...ys(true))).toBeLessThan(1.1);
    });

    it("tiles a whole number of times", () => {
        for (const [gap, closed] of [[0, false], [0.3, false], [-0.4, true]] as const) {
            const tiles = tiling(100, 22, gap, closed);
            const last = tiles[tiles.length - 1];
            expect(last.at + last.length * (closed ? 1 + gap : 1)).toBeCloseTo(100);
        }
        expect(bend(circle, pattern(-0.4))).toHaveLength(1);
    });

    it("is revealed by a trim, not moved", () => {
        expect(pathBounds(bend(line, stretchBrush, { start: 0.25, end: 0.5 })[0].path)).toEqual([25, -5, 50, 5]);
        const st = stroke({ profile: "leaf" });
        const brush = { type: "scatter" as const, shape, src: "", tint: false, gap: 0.5, size: 0.5, spread: 1, sizeJitter: 0.5, angleJitter: 40, rotation: 0, colorJitter: 0.4, seed: 7, boil: 0 };
        const whole = scatterCopies(brush, 7, stretches(wave, st), st, 10);
        const part = scatterCopies(brush, 7, stretches(wave, st, { start: 0, end: 0.4 }), st, 10);
        expect(part.length).toBeGreaterThan(5);
        expect(whole.slice(0, part.length)).toEqual(part);
    });

    it("lays overlapping copies whole, each over the one before", () => {
        const two = [...shape, { data: "M 5 2 H 10 V 8 H 5 Z", fill: null }];
        const over = bend(line, { ...pattern(-0.4), shape: two }, undefined, two);
        expect(over.slice(0, 4).map((d) => d.piece)).toEqual([0, 1, 0, 1]);
        expect(bend(line, { ...pattern(0), shape: two }, undefined, two).map((d) => d.piece)).toEqual([0, 1]);
    });
});

describe("routing", () => {
    function drawn(...graphics: Graphics2D[]) {
        const ctx = new WgpuRenderContext(400, 300, () => ({ width: 40, height: 20 }));
        ctx.execute(() => graphics.forEach((g) => ctx.draw(g)));
        const out: Node[] = [];
        const walk = (n: Node) => {
            out.push(n);
            n.children.forEach(walk);
        };
        walk(ctx.doc.root);
        return { nodes: out, missing: [...ctx.missing] };
    }
    const outline = (g: Graphics2D) => drawn(g).nodes.find((n) => n.kind === "compound")?.members?.[0].path;
    const paths = () => new Graphics2D().path({ data: "M 0 0 C 40 60 80 -60 120 0" });

    it("builds a static stroke once, a rect's too", () => {
        const profiled = { weight: 8, fill: "red", profile: "taper" } as never;
        expect(outline(paths().stroke(profiled))).toBeDefined();
        expect(outline(paths().stroke(profiled))).toBe(outline(paths().stroke(profiled)));
        const rect = () => outline(new Graphics2D().rect({ width: 60, height: 40 }).stroke(profiled));
        expect(rect()).toBe(rect());
        expect(outline(paths().stroke({ weight: 9, fill: "red", profile: "taper" } as never))).not.toBe(outline(paths().stroke(profiled)));
    });

    it("draws each fill layer in a group with its opacity and blend", () => {
        const fill = [{ type: "solid", color: "red", opacity: 0.5 }, { type: "solid", color: "blue", blend: "multiply" }];
        const { nodes } = drawn(paths().stroke({ weight: 8, fill, profile: [1] } as never));
        const groups = nodes.filter((n) => n.children[0]?.kind === "compound");
        expect(groups.map((g) => [g.opacity, g.blend])).toEqual([[0.5, "normal"], [1, "multiply"]]);
    });

    it("casts a coloured shadow from the whole stroke", () => {
        const { nodes } = drawn(paths().shadow({ blur: 8, offset: { x: 2, y: -3 }, fill: "black" }).stroke({ weight: 8, fill: "red", profile: "taper" } as never));
        expect(nodes.find((n) => n.filter)?.filter).toMatchObject({ kind: "dropShadow", dx: 2, dy: 3, sigma: 4 });
    });

    it("keeps end markers", () => {
        const { nodes } = drawn(paths().stroke({ weight: 4, fill: "red", profile: "taper", endCap: "triangle" } as never));
        expect(nodes.some((n) => n.kind === "path" && n.fill?.kind === "solid" && n.path)).toBe(true);
        expect(nodes.some((n) => n.mask === "invertAlpha")).toBe(true);
    });

    it("draws text and boolean results plain, and says so", () => {
        const brushed = { weight: 4, fill: "red", brush: { type: "nib" } } as never;
        const text = drawn(new Graphics2D().text({ text: "hi", fontFamily: "Inter", fontSize: 20 } as never).stroke(brushed));
        expect(text.missing).toContain("stroke:brush-on-text");
        expect(text.nodes.some((n) => n.kind === "text" && n.stroke)).toBe(true);
        const cut = drawn(new Graphics2D().rect({ width: 60, height: 40 }).rect({ width: 20, height: 20 }).cut().stroke(brushed));
        expect(cut.missing).toContain("stroke:brush-on-boolean");
        expect(cut.nodes.some((n) => n.kind === "compound" && n.stroke)).toBe(true);
    });

    it("paints scattered images as quads, tinted under a mask", () => {
        const scatter = (tint: boolean) => {
            const ctx = new WgpuRenderContext(400, 300, () => ({ width: 0, height: 0 }));
            ctx.images.set("a.png", { bitmap: { width: 4, height: 2 }, width: 4, height: 2 } as never);
            ctx.execute(() => ctx.draw(paths().stroke({ weight: 20, fill: "red", brush: { type: "scatter", src: "a.png", tint } } as never)));
            return { nodes: ctx.doc.nodes, missing: [...ctx.missing] };
        };
        const plain = scatter(false), tinted = scatter(true);
        expect(plain.missing).toEqual([]);
        expect(plain.nodes.filter((n) => n.fill?.kind === "image").length).toBeGreaterThan(5);
        expect(tinted.nodes.some((n) => n.mask === "alpha")).toBe(true);
        expect(canonical(line)).toBe(canonical(parseSvgPath("M 0 0 H 100")));
        expect(contoursOf(line)).toBe(contoursOf(line));
    });
});

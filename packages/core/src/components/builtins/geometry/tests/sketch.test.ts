import { describe, expect, it } from 'vitest';
import { Sketch } from '@/components/builtins/geometry/sketch';
import {
    inkPath, inkStroke, lerpSketchPens, MAX_PROFILE_STOPS, place, pressureProfile, resolveSketchPens, resolveSketchStrokes, reveal,
} from '@/components/builtins/geometry/sketch-ink';
import { profileOps } from '@/attributes/shape/stroke/profile';
import { laidOut, recorded } from '@/components/trees/tests/recording-context.fixtures';
import { Registry } from '@/document/registry';
import { ManifestAssetCatalog } from '@/assets/catalog';
import { AssetDeclaration } from '@/assets/scope';
import { declareTree } from '@/components/trees/node/node-walk';
import { ContextMap } from '@/util/context';

const line = (n: number, extra: (i: number) => number[] = () => []) =>
    Array.from({ length: n }, (_, i) => [-0.4 + (0.8 * i) / Math.max(1, n - 1), Math.sin(i / 3) * 0.2, ...extra(i)]) as never;

const PENS = { ink: { weight: 9, fill: '#23262b', cap: 'round' as const } };
const make = (props: Record<string, unknown>) => laidOut(new Sketch({ width: 200, height: 100, pens: PENS, ...props } as never));
const opsOf = (node: Sketch) => recorded(node as never).graphics.flatMap((g) => g.ops());
const kinds = (node: Sketch) => opsOf(node).map((op) => op.kind);

describe('reading strokes', () => {
    it('fills pressure in and skips what is malformed, without throwing', () => {
        const read = resolveSketchStrokes([
            { pen: 'ink', points: [[0, 0], [0.1, 0.1, 0.5, 40]] },
            { pen: 'ink', points: [] },
            { pen: 3, points: [[0, 0]] },
            { points: [[0, 0]] },
            { pen: 'ink' },
            null,
            { erase: true, weight: -4, points: [[NaN, 1], [0, 0], ['a', 1]] },
            'nonsense',
        ]);
        expect(read).toHaveLength(2);
        expect(read[0].points).toEqual([[0, 0, 1], [0.1, 0.1, 0.5, 40]]);
        expect(read[1]).toMatchObject({ erase: true, weight: 16, points: [[0, 0, 1]] });
        expect(resolveSketchStrokes('x')).toEqual([]);
        expect(resolveSketchStrokes(undefined)).toEqual([]);
    });

    it('reads pens as strokes centred on their path, and skips what is no stroke', () => {
        const pens = resolveSketchPens({ ink: { weight: 4 }, bad: 3, list: [1] });
        expect(Object.keys(pens)).toEqual(['ink']);
        expect(pens.ink.weight).toBe(4);
        expect(pens.ink.align).toBe(0);
    });

    it('tweens a pen present on both sides, and takes one present on one', () => {
        const a = resolveSketchPens({ ink: { weight: 2 }, gone: { weight: 5 } });
        const b = resolveSketchPens({ ink: { weight: 6 }, fresh: { weight: 7 } });
        const mid = lerpSketchPens(a, b, 0.5);
        expect(mid.ink.weight).toBe(4);
        expect(mid.gone.weight).toBe(5);
        expect(mid.fresh.weight).toBe(7);
    });
});

describe('the path through the points', () => {
    const read = (points: number[][]) => resolveSketchStrokes([{ pen: 'ink', points }])[0];

    it('is one cubic per gap, through every point', () => {
        const ink = inkPath(read([[0, 0], [0.2, 0.1], [0.4, 0], [0.6, 0.2]]), 100, 100);
        expect(ink.commands.map((c) => c.type)).toEqual(['M', 'C', 'C', 'C']);
        const ends = ink.commands.slice(1).map((c) => [(c as { x: number }).x, (c as { y: number }).y]);
        expect(ends).toEqual([[0.2, 0.1], [0.4, 0], [0.6, 0.2]]);
        expect(ink.at).toHaveLength(4);
        expect(ink.length).toBeGreaterThan(Math.hypot(60, 20));
        expect(ink.at[3]).toBe(ink.length);
    });

    it('measures length in px, so the box shapes it', () => {
        const wide = inkPath(read([[0, 0], [0.5, 0]]), 200, 100).length;
        const tall = inkPath(read([[0, 0], [0, 0.5]]), 200, 100).length;
        expect(wide).toBeCloseTo(100, 3);
        expect(tall).toBeCloseTo(50, 3);
    });

    it('draws a dot for a single point', () => {
        const ink = inkPath(read([[0.1, 0.1]]), 100, 100);
        expect(ink.length).toBe(0);
        expect(ink.commands.map((c) => c.type)).toEqual(['M', 'C']);
    });
});

describe('pressure', () => {
    const ink = (n: number) => inkPath(resolveSketchStrokes([{ pen: 'ink', points: line(n) }])[0], 100, 100);

    it('adds no profile when it is all 1 and the pen has none', () => {
        expect(pressureProfile([1, 1, 1], ink(3), undefined)).toBeUndefined();
    });

    it('stands at the points\' arc-length fractions', () => {
        const stops = pressureProfile([0.2, 1, 0.4], ink(3), undefined)!;
        expect(stops.map((s) => s.width)).toEqual([0.2, 1, 0.4]);
        expect(stops[0].at).toBe(0);
        expect(stops[1].at).toBeGreaterThan(0.3);
        expect(stops[1].at).toBeLessThan(0.7);
        expect(stops[2].at).toBe(1);
    });

    it('keeps what was drawn as the stroke goes on', () => {
        const pressures = Array.from({ length: 200 }, (_, i) => 0.5 + 0.4 * Math.sin(i / 7) + (i % 5) * 0.01);
        const points = pressures.map((_, i) => [-0.4 + i * 0.004, Math.sin(i / 3) * 0.2]);
        const absolute = (n: number) => {
            const path = inkPath(resolveSketchStrokes([{ pen: 'ink', points: points.slice(0, n) as never }])[0], 100, 100);
            return pressureProfile(pressures.slice(0, n), path, undefined)!.map((s) => ({ at: s.at * path.length, width: s.width }));
        };
        const path = (n: number) => absolute(n).at(-1)!.at;
        const early = absolute(120), later = absolute(200);
        // All but the last stop, which the stroke had not finished with.
        for (const stop of early.slice(0, -1)) {
            const same = later.find((s) => Math.abs(s.at - stop.at) < 1e-9 * path(200));
            expect(same?.width).toBe(stop.width);
        }
    });

    it('is thinned to at most the limit, keeping the ends and the swing', () => {
        const pressures = Array.from({ length: 400 }, (_, i) => 0.5 + 0.5 * Math.sin(i / 20));
        const stops = pressureProfile(pressures, ink(400), undefined)!;
        expect(stops.length).toBeLessThanOrEqual(MAX_PROFILE_STOPS);
        expect(stops[0].at).toBe(0);
        expect(stops[stops.length - 1].at).toBe(1);
        const widths = stops.map((s) => s.width as number);
        expect(Math.max(...widths)).toBeGreaterThan(0.95);
        expect(Math.min(...widths)).toBeLessThan(0.1);
    });

    it('is multiplied by the pen\'s own profile, within the limit', () => {
        const leaf = profileOps.resolve('leaf');
        const stops = pressureProfile(Array.from({ length: 300 }, (_, i) => (i % 2 ? 0.5 : 1)), ink(300), leaf)!;
        expect(stops.length).toBeLessThanOrEqual(MAX_PROFILE_STOPS);
        const resolved = profileOps.resolve(stops);
        expect(profileOps.at(resolved, 0).left).toBeCloseTo(0, 5);
        expect(profileOps.at(resolved, 0.5).left).toBeLessThanOrEqual(0.5 + 1e-9);
    });

    it('keeps a lone pressure that is not 1', () => {
        expect(pressureProfile([0.4], inkPath(resolveSketchStrokes([{ pen: 'ink', points: [[0, 0]] }])[0], 10, 10), undefined)).toEqual([{ at: 0, width: 0.4 }]);
    });

    it('rounds a dot\'s cap whatever the pen', () => {
        const pens = resolveSketchPens({ ink: { weight: 4, cap: 'butt' } });
        const laid = place(resolveSketchStrokes([{ pen: 'ink', points: [[0, 0]] }]), 100, 100);
        const [shown] = reveal(laid, 0, 1, 'length');
        expect(inkStroke(shown, pens)!.cap).toBe('round');
    });
});

describe('revealing', () => {
    const strokes = resolveSketchStrokes([
        { pen: 'ink', points: [[-0.4, 0, 1, 0], [-0.2, 0, 1, 100]] },
        { pen: 'ink', points: [[0, 0, 1, 1000], [0.4, 0, 1, 1300]] },
    ]);
    const laid = place(strokes, 100, 100);

    it('counts ink length across strokes in order', () => {
        // 20 px then 40 px: a third of the way is the whole first stroke.
        const third = reveal(laid, 0, 1 / 3, 'length');
        expect(third).toHaveLength(1);
        expect(third[0]).toMatchObject({ start: 0 });
        expect(third[0].end).toBeCloseTo(1, 6);
        const half = reveal(laid, 0, 0.5, 'length');
        expect(half).toHaveLength(2);
        expect(half[1].start).toBe(0);
        expect(half[1].end).toBeCloseTo(0.25, 6);
    });

    it('starts partway through a stroke without cutting its points', () => {
        const [only] = reveal(laid, 0.5, 1, 'length');
        expect(only.item.stroke.points).toHaveLength(2);
        expect(only.start).toBeCloseTo(0.25, 6);
        expect(only.end).toBe(1);
    });

    it('shows nothing for an empty window', () => {
        expect(reveal(laid, 0.5, 0.5, 'length')).toEqual([]);
        expect(reveal(laid, 0.7, 0.2, 'recorded')).toEqual([]);
    });

    it('follows the recorded milliseconds, rests included', () => {
        // 0..1300 ms: the second stroke starts at 1000/1300 = 0.77.
        const early = reveal(laid, 0, 0.5, 'recorded');
        expect(early).toHaveLength(1);
        expect(early[0].end).toBe(1);
        const mid = reveal(laid, 0, 1150 / 1300, 'recorded');
        expect(mid).toHaveLength(2);
        expect(mid[1].end).toBeCloseTo(0.5, 6);
    });

    it('makes up a clock for strokes with none, so recorded still runs', () => {
        const plain = place(resolveSketchStrokes([{ pen: 'ink', points: [[0, 0], [0.5, 0]] }, { pen: 'ink', points: [[0, 0.2]] }]), 100, 100);
        expect(plain.t1).toBeGreaterThan(plain.t0);
        expect(reveal(plain, 0, 1, 'recorded')).toHaveLength(2);
    });

    it('shows a dot where its place is reached', () => {
        const dots = place(resolveSketchStrokes([{ pen: 'ink', points: [[0, 0]] }, { pen: 'ink', points: [[0.2, 0]] }]), 100, 100);
        expect(reveal(dots, 0, 0.5, 'length')).toHaveLength(1);
        expect(reveal(dots, 0, 1, 'length')).toHaveLength(2);
    });
});

describe('the node', () => {
    const drawn = [{ pen: 'ink', points: line(12) }, { pen: 'ink', points: line(5, () => [0.5]) }];

    it('is registered as sketch', () => {
        expect(new Registry().node('sketch')).toBeDefined();
    });

    it('paints each stroke as a path and a stroke centred on it', () => {
        const node = make({ strokes: drawn });
        expect(kinds(node)).toEqual(['path', 'stroke', 'path', 'stroke']);
        const ops = opsOf(node) as { kind: string; strokes?: { align: number; profile?: unknown }[] }[];
        expect(ops[1].strokes![0].align).toBe(0);
        expect(ops[1].strokes![0].profile).toBeUndefined();
        expect(ops[3].strokes![0].profile).toBeDefined();
    });

    it('passes start and end to the shape, not the points', () => {
        const node = make({ strokes: [drawn[0]], end: 0.5 });
        const [path] = opsOf(node) as { kind: string; state: { start: number; end: number } }[];
        expect(path.state).toMatchObject({ start: 0, end: 0.5 });
    });

    it('draws nothing for a stroke whose pen is missing, and never throws', () => {
        const node = make({ strokes: [{ pen: 'nope', points: line(4) }, { points: 3 }, drawn[0]] });
        expect(kinds(node)).toEqual(['path', 'stroke']);
    });

    it('cuts what came before an eraser, and nests several', () => {
        const eraser = (x: number) => ({ erase: true, weight: 10, points: [[x, -0.3], [x, 0.3]] });
        const one = make({ strokes: [drawn[0], eraser(0), drawn[1]] });
        expect(kinds(one)).toEqual(['mask', 'path', 'stroke', 'applyMask', 'path', 'stroke', 'endMask', 'path', 'stroke']);
        expect((opsOf(one)[0] as { options: unknown }).options).toEqual({ inverted: true });

        const two = make({ strokes: [drawn[0], eraser(-0.2), drawn[1], eraser(0.2)] });
        expect(kinds(two)).toEqual([
            'mask', 'path', 'stroke', 'applyMask',
            'mask', 'path', 'stroke', 'applyMask', 'path', 'stroke', 'endMask',
            'path', 'stroke', 'endMask',
        ]);
    });

    it('cuts with one mask however many erasers follow each other', () => {
        const eraser = (x: number) => ({ erase: true, weight: 10, points: [[x, -0.3], [x, 0.3]] });
        const run = make({ strokes: [drawn[0], eraser(-0.2), eraser(0), eraser(0.2), drawn[1]] });
        expect(kinds(run)).toEqual([
            'mask', 'path', 'stroke', 'path', 'stroke', 'path', 'stroke', 'applyMask', 'path', 'stroke', 'endMask', 'path', 'stroke',
        ]);
    });

    it('draws an eraser with nothing before it as nothing', () => {
        expect(kinds(make({ strokes: [{ erase: true, weight: 10, points: line(3) }, drawn[0]] }))).toEqual(['path', 'stroke']);
    });

    it('lays a stroke\'s own stroke over its pen', () => {
        const node = make({ strokes: [{ pen: 'ink', points: line(4), stroke: { weight: 20 } }] });
        const stroke = (opsOf(node)[1] as { strokes: { weight: number; cap: string }[] }).strokes[0];
        expect(stroke).toMatchObject({ weight: 20, cap: 'round' });
    });

    it('reveals by recorded time when asked', () => {
        const timed = [{ pen: 'ink', points: [[-0.4, 0, 1, 0], [0, 0, 1, 500]] }, { pen: 'ink', points: [[0, 0, 1, 2000], [0.4, 0, 1, 2500]] }];
        expect(kinds(make({ strokes: timed, pace: 'recorded', end: 0.4 }))).toEqual(['path', 'stroke']);
        expect(kinds(make({ strokes: timed, pace: 'length', end: 0.6 }))).toEqual(['path', 'stroke', 'path', 'stroke']);
    });

    it('declares its pens\' images', () => {
        const catalog = new ManifestAssetCatalog({ image: { 'tip.png': { src: 'tip.png', width: 8, height: 8, sizeBytes: 0 } }, video: {}, audio: {}, font: {} });
        const node = new Sketch({
            width: 10, height: 10,
            pens: { chalk: { weight: 4, brush: { type: 'stamp', tip: 'tip.png' } } },
            strokes: [{ pen: 'chalk', points: line(3), stroke: { brush: { type: 'stamp', tip: 'round' } } }],
        } as never);
        node.attach({ assets: catalog, context: ContextMap.EMPTY, time: 0 });
        const scope = new AssetDeclaration(catalog);
        declareTree(node, scope);
        expect([...scope.declarations.keys()]).toEqual(['tip.png']);
    });
});

describe('the node\'s commands and tweens', () => {
    const play = (node: Sketch, data: object, steps = 10) => {
        const step = (node as unknown as { progressTo(c: object): { _stepper(): { seek(t: number): void; advance(dt: number): boolean } } })
            .progressTo({ data, duration: 1 })._stepper();
        return step;
    };

    it('animates start and end with progressTo, and a given pace holds from the first frame', () => {
        const node = make({ strokes: [{ pen: 'ink', points: line(8) }], end: 0 });
        const step = play(node, { end: 1, pace: 'recorded' });
        step.seek(0);
        expect(node.pace).toBe('recorded');
        expect(node.end).toBe(0);
        step.seek(0.5);
        expect(node.end).toBeCloseTo(0.5, 6);
        step.seek(1);
        expect(node.end).toBe(1);
    });

    it('leaves the pace alone when the command gives none', () => {
        const node = make({ strokes: [{ pen: 'ink', points: line(8) }], pace: 'recorded' });
        const step = play(node, { start: 0.5 });
        step.seek(1);
        expect(node.pace).toBe('recorded');
        expect(node.start).toBe(0.5);
    });

    it('tweens a pen\'s weight', () => {
        const node = make({ strokes: [{ pen: 'ink', points: line(3) }] });
        const step = (node as unknown as { to(c: object): { _stepper(): { seek(t: number): void } } })
            .to({ data: { pens: { ink: { weight: 21 } } }, duration: 1 })._stepper();
        step.seek(0.5);
        expect(node.pens.ink.weight).toBeCloseTo(15, 6);
    });
});

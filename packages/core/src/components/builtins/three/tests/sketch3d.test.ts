import { describe, expect, it } from 'vitest';
import { Canvas3D } from '@/components/builtins/three/canvas3d';
import { Sketch3D } from '@/components/builtins/three/sketch3d';
import { Group3D } from '@/components/builtins/three/three';
import { sketchStrokePoint } from '@/components/builtins/three/tests/sketch3d.fixtures';
import type { Node3D } from '@/components/trees/three/node3d';
import { Registry } from '@/document/registry';
import type { CompositionDocument } from '@/document/types';
import type { BoxBounds } from '@/layout/bounds';
import { geometryBounds3D } from '@/render3d/bounds3d';
import type { BufferGeometry3D } from '@/render3d/geometry';
import type { LitMaterial3D } from '@/render3d/material';
import { Scene3D } from '@/render3d/scene3d';
import { ClipInstance } from '@/runtime/clip-instance';
import { runtimeScope } from '@/runtime/document.fixtures';
import { collectBoxes, pickNode, type NodeBox } from '@/runtime/node-picking';
import { FakeMeasureContext } from '@/runtime/runtime.fixtures';

const PENS = {
    ink: { weight: 12, fill: '#ff0000' },
    marker: { weight: 20, fill: { type: 'solid', color: '#0000ff', opacity: 0.4 } },
};
const LINE = { pen: 'ink', points: [[-0.25, 0], [0.25, 0]] };
const make = (props: Record<string, unknown>): Sketch3D => new Sketch3D({ pens: PENS, ...props } as never) as Sketch3D;

interface Mesh { geometry: BufferGeometry3D; material: LitMaterial3D & { fill?: unknown; opacity?: number; depthWrite?: boolean }; transform?: { shadow?: unknown } }

function meshes(node: Sketch3D): Mesh[] {
    const scene = new Scene3D();
    (node as unknown as Node3D).render(scene);
    return scene.ops().filter((op) => op.kind === 'mesh') as unknown as Mesh[];
}
/** What is seen, without the draws that only leave depth. */
const ink = (node: Sketch3D) => meshes(node).filter((m) => m.material.opacity !== 0);
const box = (m: Mesh) => geometryBounds3D(m.geometry)!;

describe('Sketch3D', () => {
    it('is a sheet 4 by 2.25 that draws nothing until it has strokes', () => {
        const node = new Registry().instantiate({ id: 's', type: 'sketch3d', parentId: null, layerOrder: 0, props: {} }) as unknown as Sketch3D;
        expect(node).toMatchObject({ width: 4, height: 2.25, start: 0, end: 1, pace: 'length', strokes: [], pens: {} });
        expect(node.dimension).toBe('3d');
        expect(meshes(node)).toEqual([]);
        expect(meshes(make({ strokes: 'nonsense' }))).toEqual([]);
        expect(meshes(make({ width: 0, height: 0, strokes: [LINE] })).length).toBeLessThanOrEqual(2);
    });

    it('lays a stroke on the local xy plane, a weight of 12 being 0.12 wide, with round ends', () => {
        const [line] = ink(make({ strokes: [LINE] }));
        const { min, max } = box(line);
        expect(max.y - min.y).toBeCloseTo(0.12, 3);
        expect(max.x - min.x).toBeCloseTo(2 + 0.12, 3);
        expect([min.z, max.z]).toEqual([0, 0]);
    });

    it('stands the way up a flat sketch does: the top of a drawing is -y', () => {
        const [high] = ink(make({ strokes: [{ pen: 'ink', points: [[0, -0.4]] }] }));
        const { min, max } = box(high);
        expect((min.y + max.y) / 2).toBeCloseTo(0.4 * 2.25, 3);
        expect((min.x + max.x) / 2).toBeCloseTo(0, 3);
    });

    it('thins with pressure', () => {
        const [light] = ink(make({ strokes: [{ pen: 'ink', points: [[-0.2, 0, 0.5], [0.2, 0, 0.5]] }] }));
        const [full] = ink(make({ strokes: [LINE] }));
        const tall = (m: Mesh) => box(m).max.y - box(m).min.y;
        expect(tall(light)).toBeLessThan(tall(full) * 0.8);
        expect(tall(light)).toBeGreaterThan(0);
    });

    it('is unlit, casts and takes no shadow, and keeps the order drawn', () => {
        const drawn = ink(make({ strokes: [LINE, { ...LINE, pen: 'marker' }, LINE] }));
        expect(drawn.map((m) => m.material.opacity)).toEqual([1, 0.4, 1]);
        for (const { material, transform } of drawn) {
            expect(material).toMatchObject({ lighting: { type: 'unlit' }, transparent: true, depthWrite: false });
            expect(transform).toMatchObject({ shadow: false });
        }
    });

    it('sorts every stroke of a sheet as one distance, wherever its ink is', () => {
        const drawn = ink(make({ strokes: [LINE, { pen: 'ink', points: [[0.4, 0.4], [0.45, 0.3]] }] }));
        for (const { geometry } of drawn) {
            const p = geometry.position as ArrayLike<number>;
            for (let axis = 0; axis < 3; axis++) {
                const along = Array.from({ length: p.length / 3 }, (_, i) => p[i * 3 + axis]);
                expect(Math.min(...along) + Math.max(...along)).toBeCloseTo(0, 6);
            }
        }
    });

    it('leaves the depth of opaque ink only, after all of it', () => {
        const all = meshes(make({ strokes: [LINE, { ...LINE, pen: 'marker' }, LINE] }));
        expect(all.map((m) => m.material.opacity)).toEqual([1, 0.4, 1, 0, 0]);
        expect(all.slice(3).every((m) => m.material.depthWrite === true)).toBe(true);
        expect(all[3].geometry).toBe(all[0].geometry);
    });

    it('covers a spot once where a see-through stroke crosses itself, seen from either side', () => {
        const loop = Array.from({ length: 60 }, (_, i) => [0.2 * Math.cos(i / 4), 0.3 * Math.sin(i / 4)]);
        const [{ geometry }] = ink(make({ strokes: [{ pen: 'marker', points: loop }] }));
        for (const at of [0, 1, 2, 3, 4, 5]) expect(sketchStrokePoint(geometry, 0.2 * 4 * Math.cos(at), -0.3 * 2.25 * Math.sin(at))).toEqual({ front: 1, back: 1 });
        expect(sketchStrokePoint(geometry, 0, 0)).toEqual({ front: 0, back: 0 });
    });

    it('keeps the triangles of every other stroke when one is added or grows', () => {
        const strokes = [LINE, { pen: 'marker', points: [[0, 0], [0.1, 0.1]] }];
        const node = make({ strokes });
        const before = ink(node);
        node.strokes = [...strokes, { pen: 'ink', points: [[0.2, 0.2], [0.3, 0.3]] }] as never;
        const after = ink(node);
        expect(after).toHaveLength(3);
        expect(after[0].geometry).toBe(before[0].geometry);
        expect(after[1].geometry).toBe(before[1].geometry);
        expect(ink(node)[2].geometry).toBe(after[2].geometry);
    });

    it('skips erasers and pens that are not there', () => {
        const strokes = [LINE, { erase: true, weight: 40, points: [[0, 0]] }, { pen: 'lost', points: [[0, 0]] }];
        expect(ink(make({ strokes }))).toHaveLength(1);
    });

    it('takes the first colour of a gradient, and draws a brush as flat ink with its data untouched', () => {
        const brush = { type: 'stamp', tip: 'round', spacing: 0.2 };
        const pens = {
            fade: { weight: 6, fill: { type: 'linear-gradient', colors: ['#00ff00', '#0000ff'] } },
            pencil: { weight: 6, fill: '#ff0000', brush },
        };
        const node = make({ pens, strokes: [{ pen: 'fade', points: [[0, 0]] }, { pen: 'pencil', points: [[0, 0]] }] });
        expect(ink(node).map((m) => m.material.fill)).toEqual([[0, 1, 0, 1], [1, 0, 0, 1]]);
        expect(node.pens.pencil.brush).toMatchObject({ type: 'stamp' });
    });

    it('shows part of the drawing by ink, and by the recorded clock', () => {
        const second = { pen: 'ink', points: [[-0.25, 0.2], [0.25, 0.2]] };
        const quarter = ink(make({ strokes: [LINE, second], end: 0.25 }));
        expect(quarter).toHaveLength(1);
        expect(box(quarter[0]).max.x).toBeCloseTo(0.06, 2);
        const timed = [{ pen: 'ink', points: [[-0.25, 0, 1, 0], [0.25, 0, 1, 100]] }, { pen: 'ink', points: [[-0.25, 0.2, 1, 900], [0.25, 0.2, 1, 1000]] }];
        expect(ink(make({ strokes: timed, end: 0.5, pace: 'recorded' }))).toHaveLength(1);
        expect(ink(make({ strokes: timed, end: 0.75, pace: 'length' }))).toHaveLength(2);
    });

    it('is drawn on by progressTo in a document, whose pace holds from the first frame', () => {
        const instance = new ClipInstance({
            kind: 'composition',
            nodes: [
                { id: 'view', type: 'canvas3d', parentId: null, layerOrder: 0, props: { width: 400, height: 300 } },
                { id: 'note', type: 'sketch3d', parentId: 'view', layerOrder: 0, props: { pens: PENS, strokes: [LINE], end: 0 } },
            ],
            commands: [{ id: 'write', type: 'progressTo', targetId: 'note', at: 0, duration: 1, args: { end: 1, pace: 'recorded' } }],
        } as CompositionDocument, 1, runtimeScope());
        instance.build();
        const at = (time: number) => {
            instance.evaluateAt(time);
            return (instance.canvas.children[0] as unknown as Canvas3D)._allChildren[0] as unknown as Sketch3D;
        };
        expect(at(0)).toMatchObject({ end: 0, pace: 'recorded' });
        expect(ink(at(0))).toEqual([]);
        const half = at(0.5);
        expect(half.end).toBeCloseTo(0.5, 6);
        expect(box(ink(half)[0]).max.x).toBeCloseTo(0.06, 2);
        expect(at(1).end).toBe(1);
    });

    it('is picked by its ink, in a canvas and in a group', () => {
        const strokes = [{ pen: 'ink', points: [[0.2, 0], [0.4, 0]] }];
        const canvas = new Canvas3D({ width: 400, height: 300, orbit: 90, elevation: 0, distance: 6, children: [make({ strokes }), new Group3D({ x: -1, children: [make({ strokes: [LINE] }), make({})] } as never)] } as never);
        canvas.layout({ x: 0, y: 0, width: 400, height: 300 } as BoxBounds, new FakeMeasureContext());
        const boxes: NodeBox[] = [];
        collectBoxes(canvas as never, '', boxes, true);
        const sheet = boxes.find((b) => b.path === '0')!;
        expect(sheet.center.x).toBeGreaterThan(20);
        expect(sheet.width).toBeGreaterThan(sheet.height * 4);
        expect(pickNode(canvas as never, sheet.center)?.path).toBe('0');
        expect(pickNode(canvas as never, { x: sheet.center.x, y: 40 })?.path).not.toBe('0');
        expect(boxes.find((b) => b.path === '1.0')!.center.x).toBeLessThan(0);
    });
});

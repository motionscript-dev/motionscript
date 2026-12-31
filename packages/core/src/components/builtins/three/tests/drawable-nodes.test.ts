import { describe, expect, it } from 'vitest';
import { Scene3D, type Scene3DOp } from '@/render3d/scene3d';
import { Instances3D, Line3D, Model3D, ModelView3D, Points3D, Sprite3D } from "@/components/builtins/three/three";
import { Mat, Geo } from '@/render3d/builders';
import { Solid } from '@/render3d/solid/solid';
import type { Node3D } from '@/components/trees/three/node3d';

/** Every op a node records, group scope included. */
function record(node: Node3D<never> | Node3D): readonly Scene3DOp[] {
    const scene = new Scene3D();
    node.render(scene);
    return scene.ops();
}

/** The ops between a node's own push and pop. */
const drawn = (node: Node3D<never> | Node3D) => record(node).filter((o) => o.kind !== 'push' && o.kind !== 'pop');

describe('Instances3D', () => {
    const placements = [{ position: [0, 0, 0] }, { position: [1, 0, 0] }, { position: [2, 0, 0] }] as const;

    it('draws one instances op whose length is the instance count', () => {
        const [op] = drawn(new Instances3D({ geometry: Solid.box(), instances: placements, fill: 'red' }));
        expect(op).toMatchObject({ kind: 'instances', geometry: Solid.box() });
        expect(op.kind === 'instances' && op.instances).toHaveLength(3);
        expect(op.kind === 'instances' && op.material).toMatchObject({ type: 'lit', fill: 'red' });
    });

    it('carries the per-instance colours when given, and none when not', () => {
        const [tinted] = drawn(new Instances3D({
            geometry: Solid.box(), instances: placements, colors: ['red', 'green', 'blue'],
        }));
        expect(tinted.kind === 'instances' && tinted.colors).toEqual(['red', 'green', 'blue']);

        const [plain] = drawn(new Instances3D({ geometry: Solid.box(), instances: placements }));
        expect(plain.kind === 'instances' && plain.colors).toBeUndefined();
    });

    it('gives every copy the same parts', () => {
        const parts = { top: Mat.lit({ fill: 'red' }) };
        const [op] = drawn(new Instances3D({ geometry: Solid.box(), instances: placements, parts }));
        expect(op.kind === 'instances' && op.parts).toEqual(parts);
    });

    it('draws nothing without a geometry or without instances', () => {
        expect(drawn(new Instances3D({ instances: placements }))).toEqual([]);
        expect(drawn(new Instances3D({ geometry: Solid.box() }))).toEqual([]);
        expect(drawn(new Instances3D({ geometry: Solid.box(), instances: [] }))).toEqual([]);
        expect(drawn(new Instances3D({ geometry: Solid.box(), instances: { positions: [] } }))).toEqual([]);
        expect(drawn(new Instances3D({ geometry: Solid.box(), instances: { positions: [0, 1, 0] } }))).toHaveLength(1);
    });
});

describe('Points3D', () => {
    const material = (node: Points3D) => {
        const [op] = drawn(node);
        return op.kind === 'points' ? op.material : undefined;
    };

    it('draws a points op over its geometry with a bare points material', () => {
        const [op] = drawn(new Points3D({ geometry: Solid.sphere() }));
        expect(op).toMatchObject({ kind: 'points', geometry: Solid.sphere() });
        // `fill` defaults to white, which is a colour.
        expect(material(new Points3D({ geometry: Solid.sphere() }))).toEqual({ type: 'points', color: 'white' });
    });

    it('builds the material from the fill, the opacity and what of a material a point has', () => {
        expect(material(new Points3D({
            geometry: Solid.sphere(), fill: 'red', opacity: 0.4,
            material: { blend: 'additive' },
        }))).toEqual({
            type: 'points', color: 'red', opacity: 0.4, blend: 'additive',
        });
    });

    it('takes a points material as it is', () => {
        const dots = Mat.points({ size: 3 });
        expect(material(new Points3D({ geometry: Solid.sphere(), material: dots }))).toBe(dots);
    });

    it('draws nothing without a geometry', () => {
        expect(drawn(new Points3D())).toEqual([]);
    });
});

describe('Line3D', () => {
    it('paints its points as a line in metres, a 2D stroke\'s layers in thousandths of a unit', () => {
        const [op] = drawn(new Line3D({ points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] }));
        expect(op).toMatchObject({ kind: 'line', mode: 'strip', shape: { weight: 0.02, weightUnit: 'm' }, material: { fill: [1, 1, 1, 1] } });
    });

    it('closes the loop, or pairs the points into separate segments', () => {
        const mode = (props: Record<string, unknown>) => {
            const [op] = drawn(new Line3D({ points: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], ...props } as never));
            return op.kind === 'line' && op.mode;
        };
        expect(mode({})).toBe('strip');
        expect(mode({ closed: true })).toBe('loop');
        expect(mode({ segments: true })).toBe('segments');
    });

    it('draws each stroke layer, and nothing for an empty stroke', () => {
        const points = [[0, 0, 0], [1, 0, 0]];
        expect(drawn(new Line3D({ points, stroke: [{ fill: 'red', weight: 5 }, { fill: 'blue', weight: 2 }] } as never))).toHaveLength(2);
        expect(drawn(new Line3D({ points, stroke: [] } as never))).toEqual([]);
    });

    it('prefers a geometry over points, with the stroke\'s width', () => {
        const geometry = Geo.edges(Solid.box());
        const [op] = drawn(new Line3D({ geometry, points: [[0, 0, 0], [1, 1, 1]] }));
        expect(op.kind === 'line' && op.geometry).toBe(geometry);
        expect(op).toMatchObject({ shape: { weight: 0.02, weightUnit: 'm' } });
    });

    it('keeps an explicit material', () => {
        const material = Mat.lineBasic({ color: 'red' });
        const [op] = drawn(new Line3D({ points: [[0, 0, 0], [1, 0, 0]], material }));
        expect(op.kind === 'line' && op.material).toBe(material);
    });

    it('takes the dashes of its material where its stroke has none', () => {
        const dash = (stroke?: object) => (drawn(new Line3D({ points: [[0, 0, 0], [1, 0, 0]], material: Mat.lineDashed({ dashSize: 0.14, gapSize: 0.08 }), ...(stroke && { stroke }) } as never))[0] as unknown as { shape: { dash: number[] } }).shape.dash;
        expect(dash()).toEqual([0.14, 0.08]);
        expect(dash({ fill: 'red', weight: 20, dash: [100, 50] })).toEqual([0.1, 0.05]);
    });

    it('draws nothing with neither points nor geometry', () => {
        expect(drawn(new Line3D())).toEqual([]);
        expect(drawn(new Line3D({ points: [] }))).toEqual([]);
    });
});

describe('Sprite3D', () => {
    it('draws a sprite op with a bare sprite material when nothing is set', () => {
        const [op] = drawn(new Sprite3D());
        expect(op).toMatchObject({ kind: 'sprite', material: { type: 'sprite' } });
    });

    it('carries a texture as map, a colour as color, and the opacity', () => {
        const [textured] = drawn(new Sprite3D({ fill: '/dot.png', opacity: 0.5 }));
        expect(textured.kind === 'sprite' && textured.material).toEqual({ type: 'sprite', map: '/dot.png', opacity: 0.5 });
        const [coloured] = drawn(new Sprite3D({ fill: 'tomato' }));
        expect(coloured.kind === 'sprite' && coloured.material).toEqual({ type: 'sprite', color: 'tomato' });
    });

    it('keeps an explicit material', () => {
        const material = Mat.sprite({ color: 'blue' });
        const [op] = drawn(new Sprite3D({ fill: '/dot.png', material }));
        expect(op.kind === 'sprite' && op.material).toBe(material);
    });
});

describe('Model3D', () => {
    it('draws nothing without a src', () => {
        expect(drawn(new Model3D())).toEqual([]);
        expect(drawn(new Model3D({ src: '' }))).toEqual([]);
    });

    it('draws a model op from src, animation and parts', () => {
        const parts = { body: Mat.lit({ fill: 'red' }) };
        const [op] = drawn(new Model3D({
            src: '/robot.glb', animation: { clip: 'walk', time: 1.5 }, parts,
        }));
        expect(op).toMatchObject({
            kind: 'model', src: '/robot.glb', animation: [{ clip: 'walk', time: 1.5 }],
        });
        expect(op.kind === 'model' && op.parts).toBe(parts);
    });

    it('records no animation key when none is set', () => {
        const [op] = drawn(new Model3D({ src: '/robot.glb' }));
        expect(op.kind === 'model' && op.animation).toBeUndefined();
    });
});

describe('ModelView3D', () => {
    const model = (props: Record<string, unknown>) => {
        const [op] = drawn(new ModelView3D(props as never));
        return op;
    };

    it('takes the entries of a Model3D, beside its own', () => {
        const view = new ModelView3D({ src: '/a.glb' });
        expect([view.src, view.animation, view.parts]).toEqual(['/a.glb', undefined, undefined]);
    });

    it('defaults clip to empty and clipTime to 0', () => {
        const view = new ModelView3D();
        expect(view.clip).toBe('');
        expect(view.clipTime).toBe(0);
    });

    it('folds clip and clipTime into the model animation', () => {
        expect(model({ src: '/a.glb', clip: 'walk', clipTime: 2.5 })).toMatchObject({
            kind: 'model', animation: [{ clip: 'walk', time: 2.5 }],
        });
    });

    it('reads a numeric clip string as an index and anything else as a name', () => {
        const clip = (value: string) => {
            const op = model({ src: '/a.glb', clip: value });
            return op.kind === 'model' ? op.animation?.[0].clip : 'no model';
        };
        expect(clip('0')).toBe(0);
        expect(clip(' 3 ')).toBe(3);
        expect(clip('walk')).toBe('walk');
        // Not an index: a name that merely starts with digits, a fraction, a negative.
        expect(clip('2abc')).toBe('2abc');
        expect(clip('1.5')).toBe('1.5');
        expect(clip('-1')).toBe('-1');
    });

    it('leaves the clip undefined when the field is empty, so the first clip plays', () => {
        for (const clip of ['', '   ']) {
            const op = model({ src: '/a.glb', clip });
            expect(op.kind === 'model' && op.animation?.[0]).toEqual({ clip: undefined, time: 0 });
        }
    });

    it('ignores the base animation prop', () => {
        const op = model({ src: '/a.glb', animation: { clip: 'ignored', time: 9 }, clipTime: 1 });
        expect(op.kind === 'model' && op.animation).toEqual([{ clip: undefined, time: 1 }]);
    });

    it('passes the parts through', () => {
        const parts = { body: Mat.lit({ lighting: { type: 'unlit' } }) };
        const op = model({ src: '/a.glb', parts });
        expect(op.kind === 'model' && op.parts).toBe(parts);
    });

    it('draws a wireframe unit box while it has no src, so the node can still be found', () => {
        const op = model({});
        expect(op).toMatchObject({
            kind: 'mesh',
            geometry: Solid.box({ width: 1, height: 1, depth: 1 }),
            material: { type: 'lit', lighting: { type: 'unlit' }, wireframe: true, opacity: 0.7 },
        });
    });

    it('stops drawing the placeholder once a file is picked', () => {
        const kinds = drawn(new ModelView3D({ src: '/a.glb' } as never)).map((o) => o.kind);
        expect(kinds).toEqual(['model']);
    });
});

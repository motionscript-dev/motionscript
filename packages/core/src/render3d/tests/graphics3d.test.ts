import { describe, it, expect } from 'vitest';
import { Graphics3D, resolveMaterialShorthand3D } from '@/render3d/graphics3d';
import { Graphics2D } from '@/render/graphics2d';
import { Geo, Mat, Tex } from '@/render3d/builders';
import { Solid } from '@/render3d/solid/solid';
import { evaluateParametric } from '@/render3d/geometry';
import {
    lerpVector3, lerpEuler3, slerpQuaternion, resolveVector3, quaternionFromEuler,
} from '@/render3d/vector3';
import { isDataTexture3D, isSurfaceTexture3D, resolveSurfaceSource, texture3DSource } from '@/render3d/texture';
import { Rect } from "@/components/builtins/geometry/geometry";
import type { LineStroke3D } from '@/render3d/line-stroke';
import { declare3DResources } from '@/render3d/tracking';
import type { AssetScope } from '@/assets/scope';

describe('Graphics3D', () => {
    it('records drawables in order', () => {
        const g3 = new Graphics3D()
            .box({ width: 2 })
            .sphere({ radius: 1 })
            .plane();

        expect(g3.ops().map((o) => o.kind)).toEqual(['mesh', 'mesh', 'mesh']);
    });

    // The whole point of the 2D/3D split: what one node draws carries no
    // hierarchy and no lights. Those are the scene's, and live on `Scene3D`.
    it('records only drawables — no hierarchy, no lights, no scene settings', () => {
        const g3 = new Graphics3D() as unknown as Record<string, unknown>;
        for (const absent of [
            'push', 'pop', 'group', 'light', 'ambient', 'directional', 'point', 'spot',
            'hemisphere', 'area', 'camera', 'perspective', 'orthographic',
            'fog', 'background', 'environment', 'shadows', 'tone', 'post',
        ]) {
            expect(g3[absent], absent).toBeUndefined();
        }
    });

    // The load-bearing property: the flat sugar bag desugars into a canonical
    // op, so the recorded list is the same whether the author used sugar or the
    // explicit `mesh(geometry, material, transform)` form.
    it('desugars a flat shorthand bag into geometry / material / transform', () => {
        const g3 = new Graphics3D().box({
            width: 2, height: 3,
            fill: 'red', roughness: 0.4,
            position: [1, 0, 0], rotation: [0, 90, 0],
        });

        expect(g3.ops()[0]).toEqual({
            kind: 'mesh',
            geometry: Solid.box({ width: 2, height: 3 }),
            material: { type: 'lit', fill: 'red', roughness: 0.4 },
            transform: { position: [1, 0, 0], rotation: [0, 90, 0] },
        });
    });

    it('sugar and the explicit mesh() form record the same op', () => {
        const sugared = new Graphics3D().box({ width: 2, fill: 'red', position: [1, 0, 0] });
        const explicit = new Graphics3D().mesh(Solid.box({ width: 2 }), {
            material: Mat.lit({ fill: 'red' }),
            position: [1, 0, 0],
        });
        expect(sugared.ops()).toEqual(explicit.ops());
    });

    it('a material wins over the shorthand fields it states', () => {
        const g3 = new Graphics3D().box({
            width: 1,
            fill: 'red',
            roughness: 0.4,
            material: Mat.lit({ fill: 'blue', coat: {} }),
        });
        expect((g3.ops()[0] as { material: unknown }).material)
            .toEqual({ type: 'lit', fill: 'blue', roughness: 0.4, coat: {} });
    });

    it('leaves out what other engines have, naming what to write', () => {
        expect(new Graphics3D().box({ unlit: true, width: 2, normalMap: 'n.png' } as never).ops()[0]).toMatchObject({
            geometry: Solid.box({ width: 2 }),
            strays: { unlit: 'A mesh has no `unlit`: how a mesh answers light is its `lighting`: `Lighting.unlit()`, `Lighting.toon({ ramp })` or `Lighting.shader(SOURCE)`.', normalMap: 'A mesh has no `normalMap`: it is now `material: { maps: { normal } }`.' },
        });
        expect(() => (Mat as unknown as { physical(): void }).physical()).toThrow('Mat.lit(');
        expect(Object.keys(Mat)).not.toContain('physical');
        // A document's is drawn as the mesh is.
        expect(resolveMaterialShorthand3D({ fill: 'red', material: { type: 'physical', roughness: 0.2 } as never })).toEqual({ type: 'physical', fill: 'red', roughness: 0.2 });
        expect(new Graphics3D().torus({ thickness: 0.3 }).ops()[0]).toMatchObject({ geometry: Solid.torus({ thickness: 0.3 }) });
    });

    it('takes all of a material beside `fill`, as a part does', () => {
        const solid = Solid.box(), groups = { maps: { color: 'c.png' }, relief: { normal: 2 }, coat: { roughness: 0.1 }, layers: [], ior: 1.4, flat: true };
        const [op] = new Graphics3D().mesh(solid, { fill: 'red', ...groups }).ops();
        expect(op).toMatchObject({ geometry: solid, material: { type: 'lit', fill: 'red', ...groups } });
        expect(op).not.toHaveProperty('strays');
        expect(new Graphics3D().box({ width: 2, fill: 'red', ...groups }).ops()[0]).toMatchObject({ geometry: Solid.box({ width: 2 }), material: groups });
        expect(new Graphics3D().mesh(solid, { coat: { amount: 0.2 }, relief: { normal: 2 }, material: { coat: { roughness: 0.3 } } }).ops()[0]).toHaveProperty('material', { type: 'lit', coat: { roughness: 0.3 }, relief: { normal: 2 } });
    });

    it('tells the mirror and the faces of a shape from those of a material', () => {
        const [shape, material] = new Graphics3D().box({ mirror: 'x', faces: { top: 'lid' } } as never).box({ mirror: { amount: 1 }, faces: 'double' } as never).ops();
        expect(shape).toMatchObject({ geometry: Solid.box({ mirror: 'x', faces: { top: 'lid' } }), material: { type: 'lit' } });
        expect(material).toMatchObject({ geometry: Solid.box(), material: { mirror: { amount: 1 }, faces: 'double' } });
    });

    it('draws without a word it does not know, and names the nearest', () => {
        const strays = (options: object) => (new Graphics3D().box({ width: 2, ...options }).ops()[0] as { strays?: object }).strays;
        expect(strays({ roughnes: 1 })).toEqual({ roughnes: 'A mesh has no `roughnes`: did you mean `roughness`?' });
        expect(strays({ widht: 1 })).toEqual({ widht: 'A mesh has no `widht`: did you mean `width`?' });
        expect(strays({ xyzzy: 1 })).toEqual({ xyzzy: 'A mesh has no `xyzzy`: check its spelling.' });
        expect(strays({ emissiveIntensity: 2 })).toEqual({ emissiveIntensity: 'A mesh has no `emissiveIntensity`: it is `emissionStrength`.' });
        expect(strays({ castShadow: true })).toEqual({ castShadow: 'A mesh has no `castShadow`: it is `shadow`: true or false, and on a mesh `{ cast, receive }` too.' });
        expect(strays({ roughnes: undefined, segments: 2, name: 'lid' })).toBeUndefined();
        const copies = (instances: object[], more = {}) => (new Graphics3D().instances(Solid.box(), { instances, ...more } as never).ops()[0] as { strays?: Record<string, string> }).strays;
        expect(copies([{}, { on: { node: 'land' } }])!.on).toContain('Use `scatter`');
        expect(copies([{}, { position: [1, 0, 0] }], { on: { node: 'land' } })).toBeUndefined();
        expect(new Graphics3D().box({ width: 2, roughnes: 1 } as never).ops()[0]).toHaveProperty('geometry', Solid.box({ width: 2 }));
        // @ts-expect-error a misspelt field is no field
        new Graphics3D().mesh(Solid.box(), { fill: 'red', roughnes: 1 });
        // @ts-expect-error nor is one in a group
        new Graphics3D().mesh(Solid.box(), { coat: { rougness: 1 } });
    });

    it('records the material of each named part beside the mesh, and keeps it out of the geometry', () => {
        const parts = { top: { fill: 'red' } };
        expect(new Graphics3D().box({ width: 1, parts }).ops()[0]).toMatchObject({ geometry: Solid.box({ width: 1 }), material: { type: 'lit' }, parts });
    });

    it('a mesh always records a material, so the op needs no defaulting downstream', () => {
        const g3 = new Graphics3D().box();
        expect((g3.ops()[0] as { material: unknown }).material).toEqual({ type: 'lit' });
        expect(new Graphics3D().mesh(Solid.sphere()).ops()[0]).toMatchObject({
            material: { type: 'lit' },
        });
    });

    it('omits transform entirely when the bag carries no placement', () => {
        const g3 = new Graphics3D().box({ width: 1, fill: 'red' });
        expect((g3.ops()[0] as { transform: unknown }).transform).toBeUndefined();
    });

    it('isEmpty is true until something drawable is recorded', () => {
        expect(new Graphics3D().isEmpty()).toBe(true);
        expect(new Graphics3D().box().isEmpty()).toBe(false);
    });

    it('line() accepts explicit points and flattens them into a buffer geometry', () => {
        const g3 = new Graphics3D().line({
            points: [[0, 0, 0], { x: 1, y: 2, z: 3 }],
            stroke: { fill: 'white' },
        });
        expect(g3.ops()[0]).toEqual({
            kind: 'line',
            geometry: { type: 'buffer', position: new Float32Array([0, 0, 0, 1, 2, 3]) },
            material: { type: 'lineBasic', color: 'white' },
            mode: 'strip',
            shape: { weight: 1, weightUnit: 'px', dash: [], dashOffset: 0, cap: 'butt', startCap: 'butt', endCap: 'butt', join: 'miter', miterLimit: 4 },
            transform: undefined,
        });
    });

    it('line() hands the same points back as the same buffer, and a new one once a value moves', () => {
        const points: { x: number; y: number; z: number }[] = [{ x: 0, y: 0, z: 0 }, { x: 1, y: 2, z: 3 }];
        const bufferOf = () => new Graphics3D().line({ points }).ops()[0] as unknown as { geometry: { position: Float32Array } };
        const first = bufferOf().geometry;
        expect(bufferOf().geometry).toEqual(first);
        expect(bufferOf().geometry.position).toBe(first.position);
        points[1].y = 5;
        const moved = bufferOf().geometry;
        expect(moved.position).not.toBe(first.position);
        expect(Array.from(moved.position)).toEqual([0, 0, 0, 1, 5, 3]);
        expect((new Graphics3D().line({ points: [...points] }).ops()[0] as unknown as { geometry: typeof moved }).geometry.position).not.toBe(moved.position);
    });

    // The enum `closed` and `segments` replaced still exists one level down,
    // where it picks a three class.
    it('line() maps closed / segments onto the recorded mode', () => {
        const closed = new Graphics3D().line({ points: [[0, 0, 0], [1, 0, 0]], closed: true });
        expect((closed.ops()[0] as { mode: string }).mode).toBe('loop');

        const g3 = new Graphics3D().line({
            geometry: Geo.edges(Solid.box({ width: 2 })),
            segments: true,
            opacity: 0.4,
        });
        const op = g3.ops()[0] as { geometry: unknown; material: unknown; mode: string };
        expect(op.mode).toBe('segments');
        expect(op.geometry).toEqual({ type: 'edges', source: Solid.box({ width: 2 }) });
        // No `transparent` here any more — the renderer derives it from opacity.
        expect(op.material).toEqual({ type: 'lineBasic', opacity: 0.4 });
    });

    it('line() requires either points or geometry', () => {
        expect(() => new Graphics3D().line({ stroke: { fill: 'red' } })).toThrow(/points.*geometry/);
    });

    it('model() normalizes a single animation into an array', () => {
        const g3 = new Graphics3D().model({ src: '/robot.glb', animation: { clip: 'walk', time: 1.5 } });
        expect(g3.ops()[0]).toMatchObject({
            kind: 'model',
            src: '/robot.glb',
            animation: [{ clip: 'walk', time: 1.5 }],
        });
    });

    it('instances() records per-instance transforms and the count follows the array', () => {
        const placements = [{ position: [0, 0, 0] }, { position: [1, 0, 0] }] as const;
        const g3 = new Graphics3D().instances(Solid.box(), { instances: placements, material: Mat.lit() });
        expect(g3.ops()[0]).toMatchObject({ kind: 'instances', instances: placements });
    });

    it('instances() takes its places as flat arrays, and says what is wrong with them', () => {
        const flat = (instances: unknown) => () => new Graphics3D().instances(Solid.box(), { instances, material: Mat.lit() } as never);
        const positions = [0, 0, 0, 1, 2, 3];
        expect(flat({ positions, rotations: new Float32Array(6), scales: [1, 2] })().ops()[0]).toMatchObject({ kind: 'instances', instances: { positions } });
        expect(flat({ positions, scales: positions })).not.toThrow();
        expect(flat({ positions: [0, 0] })).toThrow("three numbers a copy, and 2 don't come out in threes");
        expect(flat({ positions, rotations: [0, 90] })).toThrow('6 for these 2, not 2');
        expect(flat({ positions, scales: [1, 2, 3] })).toThrow('2 or 6 for these 2, not 3');
        expect(flat({ rotations: [0, 0, 0] })).toThrow('flat arrays');
        expect(flat(undefined)).toThrow('a list with a place for each copy');
    });

    it('instances() carries per-instance colours and the node transform, and omits them when absent', () => {
        const placements = [{ position: [0, 0, 0] }, { position: [1, 0, 0] }, { position: [2, 0, 0] }] as const;
        const tinted = new Graphics3D().instances(Solid.box(), { instances: placements, material: Mat.lit(), colors: ['red', 'green', 'blue'], position: [0, 5, 0] });
        const op = tinted.ops()[0] as unknown as { instances: unknown[]; colors?: string[]; transform?: unknown };
        expect(op.instances).toHaveLength(3);
        expect(op.colors).toEqual(['red', 'green', 'blue']);
        expect(op.transform).toEqual({ position: [0, 5, 0] });

        const plain = new Graphics3D().instances(Solid.box(), { instances: placements, material: Mat.lit() }).ops()[0] as { colors?: unknown };
        expect(plain.colors).toBeUndefined();
    });

    describe('points()', () => {
        it('defaults the material to a points material', () => {
            const g3 = new Graphics3D().points(Solid.sphere());
            expect(g3.ops()[0]).toEqual({
                kind: 'points',
                geometry: Solid.sphere(),
                material: { type: 'points' },
                transform: undefined,
            });
        });

        it('keeps an explicit material and transform as given', () => {
            const material = Mat.points({ size: 0.2 });
            const g3 = new Graphics3D().points(Solid.sphere(), { material, position: [0, 1, 0] });
            const op = g3.ops()[0] as { material: unknown; transform: unknown };
            expect(op.material).toBe(material);
            expect(op.transform).toEqual({ position: [0, 1, 0] });
        });

        it('is painted by a fill, as a mesh is', () => {
            expect(new Graphics3D().points(Solid.sphere(), { fill: 'white', opacity: 0.5 }).ops()[0]).toMatchObject({ material: { type: 'points', color: 'white', opacity: 0.5 } });
        });
    });

    describe('one object says what is drawn', () => {
        const g3 = () => new Graphics3D() as unknown as Record<string, (...given: unknown[]) => Graphics3D>;
        const box = Solid.box(), steel = Mat.lit({ metalness: 1 });

        it('stops a call written as it was before 2.0, with what to write', () => {
            expect(() => g3().mesh(box, steel, { position: [0, 1, 0] })).toThrow('`mesh` takes one object now: write `g.mesh(geometry, { material, position: [0, 1, 0] })`.');
            expect(() => g3().mesh(box, steel)).toThrow('takes one object now');
            expect(() => g3().mesh(box, undefined, { position: [0, 1, 0] })).toThrow('takes one object now');
            expect(() => g3().instances(box, steel, [{}])).toThrow('write `g.instances(geometry, { instances: places, material })`.');
            expect(() => g3().instances(box, {})).toThrow('a place for each copy');
            expect(() => g3().points(box, Mat.points())).toThrow('takes one object now');
            expect(() => g3().shape(box, { fill: 'red' })).toThrow('it is `mesh`');
        });

        it('stops one that places what it draws inside a transform', () => {
            const transform = { position: [0, 1, 0] };
            expect(() => g3().line({ points: [[0, 0, 0]], transform })).toThrow('A line has no `transform`: write `position`, `rotation` and `scale` beside `points`.');
            expect(() => g3().particles({ count: 1, material: steel, transform })).toThrow('no `transform`');
            expect(() => g3().instances(box, { instances: [{}], transform })).toThrow('no `transform`');
            expect(() => g3().mesh(box, { transform })).toThrow('no `transform`');
        });

        it('places particles as it does a mesh', () => {
            expect(new Graphics3D().particles({ count: 1, material: steel, position: [0, 1, 0] }).ops()[0]).toMatchObject({ transform: { position: [0, 1, 0] } });
        });

        it.each([
            ['mesh', [box, { roughnes: 1 }], 'roughnes', 'A mesh has no `roughnes`: did you mean `roughness`?'],
            ['instances', [box, { instances: [], colours: [] }], 'colours', 'A set of instances has no `colours`: did you mean `colors`?'],
            ['points', [box, { fil: 'red' }], 'fil', 'A cloud of points has no `fil`: did you mean `fill`?'],
            ['line', [{ points: [[0, 0, 0]], stoke: {} }], 'stoke', 'A line has no `stoke`: did you mean `stroke`?'],
            ['sprite', [{ positon: [0, 0, 0] }], 'positon', 'A sprite has no `positon`: did you mean `position`?'],
            ['model', [{ src: 'a.glb', animatoin: [] }], 'animatoin', 'A model has no `animatoin`: did you mean `animation`?'],
            ['particles', [{ count: 1, material: steel, softt: 1 }], 'softt', 'A set of particles has no `softt`: did you mean `soft`?'],
            ['volume', [{ material: {}, dept: 1 }], 'dept', 'A volume has no `dept`: did you mean `depth`?'],
        ])('sets aside a word `%s` does not have', (call, given, key, message) => {
            expect(g3()[call](...given).ops()[0]).toMatchObject({ strays: { [key]: message } });
        });

        it('keeps the very material it is given alone', () => {
            expect(new Graphics3D().mesh(box, { material: steel }).ops()[0]).toHaveProperty('material', steel);
            expect((new Graphics3D().mesh(box, { material: steel }).ops()[0] as { material: unknown }).material).toBe(steel);
        });
    });

    describe('sprite()', () => {
        it('defaults to a bare sprite material', () => {
            expect(new Graphics3D().sprite({}).ops()[0]).toEqual({
                kind: 'sprite',
                material: { type: 'sprite' },
                transform: undefined,
            });
        });

        it('carries a texture fill as map and a colour fill as colour', () => {
            const textured = new Graphics3D().sprite({ fill: '/dot.png', opacity: 0.5 }).ops()[0] as { material: unknown };
            expect(textured.material).toEqual({ type: 'sprite', map: '/dot.png', opacity: 0.5 });

            const coloured = new Graphics3D().sprite({ fill: 'tomato' }).ops()[0] as { material: unknown };
            expect(coloured.material).toEqual({ type: 'sprite', color: 'tomato' });
        });

        it('lets an explicit material win over the fill and opacity', () => {
            const material = Mat.sprite({ color: 'blue' });
            const op = new Graphics3D().sprite({ fill: '/dot.png', opacity: 0.1, material }).ops()[0] as { material: unknown };
            expect(op.material).toBe(material);
        });

        it('picks the placement fields into the transform and leaves the material keys out of it', () => {
            const op = new Graphics3D().sprite({ fill: 'red', position: [1, 2, 3], scale: 2, opacity: 0.3 }).ops()[0] as { transform: unknown };
            expect(op.transform).toEqual({ position: [1, 2, 3], scale: 2 });
        });
    });

    describe('line() strokes and points', () => {
        it('takes the words of a 2D stroke, its paint apart from its shape', () => {
            const op = new Graphics3D().line({
                points: [[0, 0, 0], [1, 0, 0]],
                stroke: { fill: 'white', weight: 2, dash: [0.3, 0.1] },
                opacity: 0.6,
            }).ops()[0] as { material: unknown };
            expect(op.material).toEqual({
                type: 'lineBasic', color: 'white', opacity: 0.6,
            });
            expect(op).toMatchObject({ shape: { weight: 2, weightUnit: 'px', dash: [0.3, 0.1], cap: 'butt', join: 'miter', miterLimit: 4 } });
        });

        it('repeats the dash as the gap when the pair has one entry', () => {
            const op = new Graphics3D().line({
                points: [[0, 0, 0], [1, 0, 0]],
                stroke: { dash: [0.25] as unknown as [number, number] },
            }).ops()[0];
            expect(op).toMatchObject({ shape: { dash: [0.25, 0.25] } });
            expect(new Graphics3D().line({ points: [[0, 0, 0], [1, 0, 0]], stroke: { dash: 0.25 } }).ops()[0]).toMatchObject({ shape: { dash: [0.25, 0.25] } });
        });

        it('counts a material\'s own width and dashes where the stroke says none', () => {
            const shape = (stroke?: LineStroke3D) => (new Graphics3D().line({
                points: [[0, 0, 0], [1, 0, 0]], material: Mat.lineDashed({ width: 3, dashSize: 0.4, gapSize: 0.2, scale: 2 }), stroke,
            }).ops()[0] as unknown as { shape: unknown }).shape;
            expect(shape()).toMatchObject({ weight: 3, dash: [0.2, 0.1] });
            expect(shape({ weight: 0.01, weightUnit: 'm', dash: [1], startCap: 'round' })).toMatchObject({ weight: 0.01, weightUnit: 'm', dash: [1, 1], cap: 'butt', startCap: 'round' });
        });

        it('paints with any fill, laid over the whole line', () => {
            const fill = { type: 'linearGradient', colors: ['red', 'blue'] } as never;
            expect(new Graphics3D().line({ points: [[0, 0, 0], [1, 0, 0]], stroke: { fill } }).ops()[0]).toMatchObject({ material: { type: 'lit', lighting: { type: 'unlit' }, fill, fillSpan: 'object' } });
        });

        it('leaves out what only a flat stroke has, and says so', () => {
            const stroke = { weight: 2, align: 'inside', brush: 'ink', endCap: 'arrow', widthUnit: 'm' } as never;
            const [op] = new Graphics3D().line({ points: [[0, 0, 0], [1, 0, 0]], stroke }).ops() as unknown as [{ strays: Record<string, string>; shape: unknown }];
            expect(Object.keys(op.strays)).toEqual(['stroke.align', 'stroke.brush', 'stroke.widthUnit', 'stroke.endCap']);
            expect(op.strays['stroke.endCap']).toBe('`stroke.endCap` is "arrow", and a 3D line\'s is "butt", "round", "square".');
            expect(op.shape).toMatchObject({ weight: 2, weightUnit: 'px', endCap: 'butt' });
        });

        it('keeps a given material whole, ignoring the stroke and opacity', () => {
            const material = Mat.lineBasic({ color: 'red' });
            const op = new Graphics3D().line({
                points: [[0, 0, 0], [1, 0, 0]], material, stroke: { dash: [1, 1] }, opacity: 0.2,
            }).ops()[0] as { material: unknown };
            expect(op.material).toBe(material);
        });

        it('broadcasts a scalar point to all three axes and fills a missing component with 0', () => {
            const op = new Graphics3D().line({
                points: [2, [1, 2] as unknown as [number, number, number], { x: 5 } as never, { x: 1, y: 2, z: 3 }],
            }).ops()[0] as unknown as { geometry: { position: Float32Array } };
            expect(Array.from(op.geometry.position)).toEqual([2, 2, 2, 1, 2, 0, 5, 0, 0, 1, 2, 3]);
        });

        it('prefers a geometry over points, and takes the placement fields as the transform', () => {
            const geometry = Geo.edges(Solid.box());
            const op = new Graphics3D().line({
                points: [[0, 0, 0]], geometry, position: [0, 1, 0],
            }).ops()[0] as { geometry: unknown; transform: unknown };
            expect(op.geometry).toBe(geometry);
            expect(op.transform).toEqual({ position: [0, 1, 0] });
        });
    });
});

describe('Geo / Mat / Tex builders', () => {
    it('stamp the discriminant onto the params', () => {
        expect(Solid.box({ width: 2 })).toMatchObject({ type: 'solid' });
        expect(Mat.lit({ fill: 'red' })).toEqual({ type: 'lit', fill: 'red' });
        expect(Tex.image('/wood.png', { repeat: [2, 2] })).toEqual({ src: '/wood.png', repeat: [2, 2] });
    });

    it('polyhedron helpers select the right shape', () => {
        expect(Solid.polyhedron({ shape: "icosahedron", segments: 2 }))
            .toEqual(Solid.polyhedron({ shape: 'icosahedron', segments: 2 }));
    });

    // No `key`: identity comes from the source object, which the contract already
    // requires to be hoisted.
    it('Tex.surface takes a 2D source value and defaults its buffer size', () => {
        const source = new Graphics2D();
        expect(Tex.surface(source)).toEqual({ source, width: 512, height: 512 });
        expect(Tex.surface(source, { width: 1024, height: 640, flipY: false }))
            .toEqual({ source, width: 1024, height: 640, flipY: false });
    });
});

describe('Texture3D discrimination', () => {
    it('separates the three texture forms', () => {
        const image = Tex.image('/wood.png');
        const data = Tex.data(new Uint8Array(4), 1, 1);
        const surface = Tex.surface(new Graphics2D(), { width: 8, height: 8 });

        expect(isDataTexture3D(data)).toBe(true);
        expect(isDataTexture3D(surface)).toBe(false);
        expect(isSurfaceTexture3D(surface)).toBe(true);
        expect(isSurfaceTexture3D(image)).toBe(false);
        expect(isSurfaceTexture3D('/wood.png')).toBe(false);
    });

    // A surface has no manifest asset, so the tracking pass must see "nothing to
    // request", not a file called `undefined`.
    it('reports no asset source for data and surface textures', () => {
        expect(texture3DSource('/wood.png')).toBe('/wood.png');
        expect(texture3DSource(Tex.image('/wood.png'))).toBe('/wood.png');
        expect(texture3DSource(Tex.data(new Uint8Array(4), 1, 1))).toBeNull();
        expect(texture3DSource(Tex.surface(new Graphics2D(), { width: 8, height: 8 }))).toBeNull();
    });

    // The two arms are drawn completely differently — a Graphics2D is replayed into
    // a render context, a Node2D is laid out and rendered — so the narrowing is
    // load-bearing, not cosmetic.
    it('resolveSurfaceSource separates the two source arms', () => {
        const graphics = new Graphics2D();
        const node = new Rect({ width: 8, height: 8 });

        expect(resolveSurfaceSource(graphics)).toEqual({ kind: 'graphics', graphics });
        expect(resolveSurfaceSource(node)).toEqual({ kind: 'node', node });
    });

    it('declare3DResources skips a Graphics2D surface map and still finds image maps', () => {
        const requested: string[] = [];
        const assets = {
            subtree: () => { },
            loader: (key: string) => { if (key.startsWith('3d:image:')) requested.push(key.slice('3d:image:'.length)); },
        } as unknown as AssetScope;

        const g3 = new Graphics3D()
            .plane({ fill: Tex.surface(new Graphics2D(), { width: 8, height: 8 }) })
            .plane({ fill: '/wood.png' });
        declare3DResources(g3, assets);

        expect(requested).toEqual(['/wood.png']);
    });
});

describe('evaluateParametric', () => {
    it('builds a (segments+1)^2 vertex grid with two triangles per cell', () => {
        const buffer = evaluateParametric({
            type: 'parametric',
            segments: 2,
            vertex: (u, v) => ({ x: u, y: 0, z: v }),
        });

        expect(buffer.type).toBe('buffer');
        expect(buffer.position).toHaveLength(9 * 3);     // 3x3 vertices
        expect(buffer.index).toHaveLength(2 * 2 * 6);    // 4 cells, 2 tris, 3 indices
        expect(buffer.uv).toHaveLength(9 * 2);
    });

    it('samples the vertex callback across the full 0..1 range on both axes', () => {
        const buffer = evaluateParametric({
            type: 'parametric',
            segments: [1, 1],
            vertex: (u, v) => ({ x: u, y: 0, z: v }),
        });
        // 2x2 grid: (0,0) (1,0) (0,1) (1,1) — x carries u, z carries v.
        expect(Array.from(buffer.position as Float32Array)).toEqual([
            0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 1,
        ]);
    });

    it('accepts a tuple vertex and non-square segment counts', () => {
        const buffer = evaluateParametric({
            type: 'parametric',
            segments: [3, 1],
            vertex: (u, v) => [u, v, 0],
        });
        expect(buffer.position).toHaveLength(4 * 2 * 3);
        expect(buffer.index).toHaveLength(3 * 1 * 6);
    });

    it('emits a linear-rgb colour buffer only when a colour callback is given', () => {
        const plain = evaluateParametric({
            type: 'parametric', segments: 1, vertex: () => ({ x: 0, y: 0, z: 0 }),
        });
        expect(plain.color).toBeUndefined();

        const tinted = evaluateParametric({
            type: 'parametric', segments: 1,
            vertex: () => ({ x: 0, y: 0, z: 0 }),
            color: () => 'red',
        });
        expect(tinted.color).toHaveLength(4 * 3);
        // Linear-light red — what a vertex-colour buffer wants, not gamma sRGB.
        expect(Array.from(tinted.color as Float32Array).slice(0, 3)).toEqual([1, 0, 0]);
    });

    describe('with `changes`', () => {
        const surface = (height: number, changes: readonly unknown[] | undefined, count = { calls: 0 }) => ({
            type: 'parametric' as const, segments: 20, changes,
            vertex: (u: number, v: number) => { count.calls++; return [u, height, v] as const; },
        });

        it('is worked out again only when one of them does', () => {
            const count = { calls: 0 };
            const first = evaluateParametric(surface(1, [1, 'a'], count));
            expect(count.calls).toBe(21 * 21);
            expect(evaluateParametric(surface(1, [1, 'a'], count))).toBe(first);
            expect(count.calls).toBeLessThan(21 * 21 + 10);
            const next = evaluateParametric(surface(2, [2, 'a'], count));
            expect(next.position[1]).toBe(2);
            // The first is still there for whoever draws it.
            expect(evaluateParametric(surface(1, [1, 'a'], count))).toBe(first);
        });

        it('is worked out every time without them', () => {
            const count = { calls: 0 };
            evaluateParametric(surface(1, undefined, count));
            evaluateParametric(surface(1, undefined, count));
            expect(count.calls).toBe(2 * 21 * 21);
        });

        it('tells apart two surfaces of one component that list the same', () => {
            expect(evaluateParametric(surface(5, [])).position[1]).toBe(5);
            expect(evaluateParametric(surface(6, [])).position[1]).toBe(6);
            const tinted = (color: string) => evaluateParametric({ ...surface(5, []), color: () => color });
            expect(Array.from(tinted('red').color!).slice(0, 3)).toEqual([1, 0, 0]);
            expect(Array.from(tinted('lime').color!).slice(0, 3)).toEqual([0, 1, 0]);
        });

        it('keeps one with a hole in it, whose points are not numbers', () => {
            const torn = () => evaluateParametric({ type: 'parametric', segments: 4, changes: [], vertex: (u, v) => [u, NaN, v] });
            expect(torn()).toBe(torn());
        });
    });

});

describe('3D math', () => {
    it('resolveVector3 accepts objects, tuples and scalar broadcast', () => {
        expect(resolveVector3({ x: 1, y: 2, z: 3 })).toEqual({ x: 1, y: 2, z: 3 });
        expect(resolveVector3([1, 2, 3])).toEqual({ x: 1, y: 2, z: 3 });
        expect(resolveVector3(2)).toEqual({ x: 2, y: 2, z: 2 });
        expect(resolveVector3(undefined)).toEqual({ x: 0, y: 0, z: 0 });
    });

    it('lerpVector3 interpolates component-wise', () => {
        expect(lerpVector3({ x: 0, y: 0, z: 0 }, { x: 10, y: 20, z: 30 }, 0.5))
            .toEqual({ x: 5, y: 10, z: 15 });
    });

    it('lerpEuler3 interpolates angles and snaps the discrete order', () => {
        const out = lerpEuler3({ x: 0, y: 0, z: 0, order: 'XYZ' }, { x: 90, y: 0, z: 0, order: 'ZYX' }, 0.25);
        expect(out.x).toBe(22.5);
        expect(out.order).toBe('XYZ');
        expect(lerpEuler3({ x: 0, y: 0, z: 0, order: 'XYZ' }, { x: 90, y: 0, z: 0, order: 'ZYX' }, 0.75).order)
            .toBe('ZYX');
    });

    it('slerpQuaternion returns the endpoints exactly', () => {
        const a = quaternionFromEuler({ x: 0, y: 0, z: 0 });
        const b = quaternionFromEuler({ x: 0, y: 90, z: 0 });
        expect(slerpQuaternion(a, b, 0)).toMatchObject({ w: expect.closeTo(a.w, 6) });
        expect(slerpQuaternion(a, b, 1)).toMatchObject({ w: expect.closeTo(b.w, 6) });
    });

    it('slerpQuaternion stays on the unit hypersphere', () => {
        const a = quaternionFromEuler({ x: 30, y: 0, z: 0 });
        const b = quaternionFromEuler({ x: 0, y: 150, z: 20 });
        for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) {
            const q = slerpQuaternion(a, b, t);
            expect(Math.hypot(q.x, q.y, q.z, q.w)).toBeCloseTo(1, 6);
        }
    });

    // Both q and -q describe the same rotation; slerp must pick the nearer
    // representative or the object spins the long way round.
    it('slerpQuaternion takes the short arc when the inputs face away', () => {
        const a = { x: 0, y: 0, z: 0, w: 1 };
        const b = { x: 0, y: 0, z: 0, w: -1 };   // identity, negated
        const mid = slerpQuaternion(a, b, 0.5);
        expect(Math.abs(mid.w)).toBeCloseTo(1, 6);
        expect(mid.x).toBeCloseTo(0, 6);
    });

    it('quaternionFromEuler treats input as degrees', () => {
        // 180° about Y is (0, 1, 0, 0) — if this were radians it would be nowhere near.
        const q = quaternionFromEuler({ x: 0, y: 180, z: 0 });
        expect(q.y).toBeCloseTo(1, 6);
        expect(q.w).toBeCloseTo(0, 6);
    });
});

describe('parts as they are written', () => {
    const red = { fill: 'red' };

    it('leaves out what is unset, and sets aside what is no material', () => {
        const on = new Graphics3D().box({ parts: { top: red, left: undefined, right: null, front: false, back: 'lime' } as never });
        expect(on.ops()).toMatchObject([{ parts: { top: red }, misfits: { front: false, back: 'lime' } }]);
        expect(Object.keys((on.ops()[0] as { parts: object }).parts)).toEqual(['top']);
        const off = new Graphics3D().box({ parts: { top: undefined } }).instances({ type: 'buffer', position: [] }, { instances: [{}], parts: { a: undefined } }).model({ src: 'a.glb', parts: { a: undefined } });
        for (const op of off.ops()) {
            expect(op).toMatchObject({ parts: {} });
            expect(op).not.toHaveProperty('misfits');
        }
        expect(off.ops()[1]).toMatchObject({ material: { type: 'lit' } });
    });

    it('takes a whole set as it is', () => {
        const parts = { top: red };
        expect((new Graphics3D().box({ parts }).ops()[0] as { parts: object }).parts).toBe(parts);
    });
});

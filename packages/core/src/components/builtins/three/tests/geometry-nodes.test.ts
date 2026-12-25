import { describe, expect, it } from 'vitest';
import { Scene3D, type Scene3DOp } from '@/render3d/scene3d';
import { Mesh3D, Box3D, Capsule3D, Circle3D, Cone3D, Cylinder3D, Extrude3D, Lathe3D, Plane3D, Polyhedron3D, Ring3D, Sphere3D, Torus3D, TorusKnot3D, Tube3D } from "@/components/builtins/three/three";
import { Mat } from '@/render3d/builders';
import type { LitMaterial3D } from '@/render3d/material';
import { resolveLitMaterial3D } from '@/render3d/material-lit';
import { Solid } from '@/render3d/solid/solid';
import type { Node3D } from '@/components/trees/three/node3d';
import { Fills } from '@/attributes/shape/fill/chain';

/** The one mesh op a node records. */
function meshOf(node: Node3D): Extract<Scene3DOp, { kind: 'mesh' }> {
    const scene = new Scene3D();
    node.render(scene);
    const op = scene.ops().find((o) => o.kind === 'mesh');
    if (op?.kind !== 'mesh') throw new Error('no mesh recorded');
    return op;
}

describe('Mesh3D', () => {
    it('draws nothing without a geometry', () => {
        const scene = new Scene3D();
        new Mesh3D().render(scene);
        expect(scene.ops().map((o) => o.kind)).toEqual(['push', 'pop']);
        expect(scene.isEmpty()).toBe(true);
    });

    it('draws the geometry prop through a lit material, white by default, with no other keys', () => {
        const geometry = Solid.torusKnot({ radius: 2 });
        const op = meshOf(new Mesh3D({ geometry }));
        expect(op.geometry).toBe(geometry);
        // `fill` defaults to white; every shorthand key stays absent so the
        // renderer's own defaults apply.
        expect(op.material).toEqual({ type: 'lit', fill: 'white' });
    });

    it('defaults fill to white and leaves every other material key unset', () => {
        const mesh = new Mesh3D();
        expect(mesh.fill).toBe('white');
        for (const key of [
            'material', 'opacity', 'roughness', 'metalness', 'emission', 'emissionStrength', 'parts', 'surface',
        ]) {
            expect((mesh as unknown as Record<string, unknown>)[key], key).toBeUndefined();
        }
    });

    it('copies the shorthand keys that are set onto the material, and only those', () => {
        const op = meshOf(new Mesh3D({
            geometry: Solid.box(), fill: 'tomato', roughness: 0.3, metalness: 1, opacity: 0.5,
            material: { wireframe: true, flat: true, coat: { roughness: 0.1 } },
        }));
        expect(op.material).toMatchObject({
            type: 'lit', fill: 'tomato', roughness: 0.3, metalness: 1, opacity: 0.5,
            wireframe: true, flat: true, coat: { roughness: 0.1 },
        });
        expect(op.material).not.toHaveProperty('vertexColors');
        expect(op.material).not.toHaveProperty('emissionStrength');
    });

    it('lets a material win over the six by what it states, and one of another kind altogether', () => {
        const op = meshOf(new Mesh3D({ geometry: Solid.box(), material: Mat.lit({ roughness: 0.2 }), fill: 'red', roughness: 1 }));
        expect(op.material).toEqual({ type: 'lit', fill: 'red', roughness: 0.2 });
        const normals = Mat.normal();
        expect(meshOf(new Mesh3D({ geometry: Solid.box(), material: normals, fill: 'red' })).material).toBe(normals);
    });

    it('takes the groups of a material beside its fill', () => {
        const op = meshOf(new Mesh3D({ geometry: Solid.box(), fill: 'red', coat: { amount: 0.5 }, relief: { normal: 2 }, material: { relief: { normal: 1 } } }));
        expect(op.material).toEqual({ type: 'lit', fill: 'red', coat: { amount: 0.5 }, relief: { normal: 1 } });
        // @ts-expect-error a misspelt field is no field
        new Mesh3D({ geometry: Solid.box(), roughnes: 1 });
        expect(() => new Mesh3D({}).set({ coat: {} } as never)).toThrow('change it with `materialTo`');
    });

    it('stops at an entry engine 1 had, naming what to write', () => {
        const old = { geometry: Solid.box(), clearcoat: 1 } as never;
        expect(() => new Mesh3D(old)).toThrow('has no `clearcoat`: it is now `material: { coat: { amount } }`.');
        expect(() => new Mesh3D({}).set({ normalMap: 'n.png' } as never)).toThrow('material: { maps: { normal } }');
        expect(new Torus3D({ thickness: 0.2 }).thickness).toBe(0.2);
    });

    it('draws a fill as a colour, a picture, or a surface painted with it', () => {
        const drawn = (fill: unknown) => {
            const { color, maps } = resolveLitMaterial3D(meshOf(new Mesh3D({ geometry: Solid.box(), fill: fill as never })).material as LitMaterial3D);
            return { color, picture: maps.color };
        };
        expect(drawn('red')).toEqual({ color: 'red', picture: undefined });
        expect(drawn('/wood.png')).toEqual({ color: undefined, picture: '/wood.png' });
        expect(drawn(Fills.linearGradient(['red', 'blue']))).toMatchObject({ color: undefined, picture: { static: true } });
    });
});

describe('the geometry nodes', () => {
    // [node, the solid it records, what a bare node records beyond it]
    const cases: [string, () => Mesh3D, Solid][] = [
        ['Box3D', () => new Box3D(), Solid.box()],
        ['Sphere3D', () => new Sphere3D(), Solid.sphere({ segments: [64, 32] })],
        ['Plane3D', () => new Plane3D(), Solid.plane()],
        ['Cylinder3D', () => new Cylinder3D(), Solid.cylinder({ segments: 64 })],
        ['Cone3D', () => new Cone3D(), Solid.cone({ segments: 64 })],
        ['Torus3D', () => new Torus3D(), Solid.torus({ segments: [32, 96] })],
        ['TorusKnot3D', () => new TorusKnot3D(), Solid.torusKnot()],
        ['Circle3D', () => new Circle3D(), Solid.circle({ segments: 64 })],
        ['Ring3D', () => new Ring3D(), Solid.ring({ segments: 64 })],
        ['Capsule3D', () => new Capsule3D(), Solid.capsule({ segments: [64, 16] })],
        // The one node whose parameter has a default of its own.
        ['Polyhedron3D', () => new Polyhedron3D(), Solid.polyhedron({ shape: 'icosahedron' })],
    ];

    it.each(cases)('%s records its shape, a round one smooth, when no parameter is set', (_name, make, expected) => {
        expect(meshOf(make()).geometry).toEqual(expected);
    });

    it('covers the 11 geometry nodes that draw with no parameter set', () => {
        expect(cases).toHaveLength(11);
    });

    it('draws no extrusion, lathe or tube until it has an outline or points to sweep', () => {
        const scene = new Scene3D();
        for (const node of [new Extrude3D(), new Extrude3D({ path: '' }), new Lathe3D({ points: [{ x: 1, y: 0 }] }), new Tube3D({ points: [[0, 0, 0]] })]) {
            (node as unknown as { render(scene: Scene3D): void }).render(scene);
        }
        expect(scene.ops().filter((o) => o.kind === 'mesh')).toEqual([]);
    });

    it('turns a lathe profile of { x, y } points about the vertical axis', () => {
        expect(meshOf(new Lathe3D({ points: [{ x: 1, y: 0 }, { x: 0.5, y: 2 }] })).geometry).toEqual(Solid.lathe({ points: [[1, 0], [0.5, 2]] }));
    });

    // [node, props set, the geometry that must be recorded]
    const parameters: [string, () => Mesh3D, Solid][] = [
        ['Box3D', () => new Box3D({ width: 2, height: 3, depth: 4, cornerRadius: 0.2, segments: [2, 2, 2] }),
            Solid.box({ width: 2, height: 3, depth: 4, cornerRadius: 0.2, segments: [2, 2, 2] })],
        ['Sphere3D', () => new Sphere3D({ radius: 2, segments: [16, 8], startAngle: 10, sweep: 200, startLatitude: 20, latitudeSweep: 90 }),
            Solid.sphere({ radius: 2, segments: [16, 8], startAngle: 10, sweep: 200, startLatitude: 20, latitudeSweep: 90 })],
        ['Plane3D', () => new Plane3D({ width: 5, height: 6, segments: 4 }),
            Solid.plane({ width: 5, height: 6, segments: 4 })],
        ['Cylinder3D', () => new Cylinder3D({ radius: [0.5, 1], height: 3, segments: [8, 2], capped: false, startAngle: 5, sweep: 90 }),
            Solid.cylinder({ radius: [0.5, 1], height: 3, segments: [8, 2], capped: false, startAngle: 5, sweep: 90 })],
        ['Cone3D', () => new Cone3D({ radius: 2, height: 4, segments: [12, 3], capped: false, startAngle: 0, sweep: 180 }),
            Solid.cone({ radius: 2, height: 4, segments: [12, 3], capped: false, startAngle: 0, sweep: 180 })],
        ['Torus3D', () => new Torus3D({ radius: 3, thickness: 0.5, segments: [8, 24], startAngle: 0, sweep: 270 }),
            Solid.torus({ radius: 3, thickness: 0.5, segments: [8, 24], startAngle: 0, sweep: 270 })],
        ['TorusKnot3D', () => new TorusKnot3D({ radius: 2, thickness: 0.2, segments: [32, 6], windings: [3, 5] }),
            Solid.torusKnot({ radius: 2, thickness: 0.2, segments: [32, 6], windings: [3, 5] })],
        ['Circle3D', () => new Circle3D({ radius: 2, segments: 12, startAngle: 30, sweep: 120 }),
            Solid.circle({ radius: 2, segments: 12, startAngle: 30, sweep: 120 })],
        ['Ring3D', () => new Ring3D({ radius: 2, innerRadius: 1, segments: [16, 2], startAngle: 0, sweep: 90 }),
            Solid.ring({ radius: 2, innerRadius: 1, segments: [16, 2], startAngle: 0, sweep: 90 })],
        ['Capsule3D', () => new Capsule3D({ radius: 0.4, height: 2, segments: [8, 4] }),
            Solid.capsule({ radius: 0.4, height: 2, segments: [8, 4] })],
        ['Polyhedron3D', () => new Polyhedron3D({ shape: 'dodecahedron', radius: 2, segments: 1 }),
            Solid.polyhedron({ shape: 'dodecahedron', radius: 2, segments: 1 })],
        ['Extrude3D', () => new Extrude3D({ path: 'M0 0 L1 0 L1 1 Z', depth: 2, segments: 6, bevel: { size: 0.2 } }),
            Solid.extrude({ path: 'M0 0 L1 0 L1 1 Z', depth: 2, segments: 6, bevel: { size: 0.2 } })],
        ['Lathe3D', () => new Lathe3D({ points: [[1, 0, 0], [1, 1, 0]], segments: 20, startAngle: 0, sweep: 180 }),
            Solid.lathe({ points: [[1, 0], [1, 1]], segments: 20, startAngle: 0, sweep: 180 })],
        ['Tube3D', () => new Tube3D({ points: [[0, 0, 0], [1, 1, 1]], radius: 0.1, segments: [10, 4], closed: true }),
            Solid.tube({ points: [[0, 0, 0], [1, 1, 1]], radius: 0.1, segments: [10, 4], closed: true })],
    ];

    it.each(parameters)('%s gathers every parameter it declares into its solid', (_name, make, expected) => {
        expect(meshOf(make()).geometry).toEqual(expected);
    });

    it('rebuilds the geometry when a parameter changes: every parameter is a live prop', () => {
        const sphere = new Sphere3D({ radius: 1 });
        expect(meshOf(sphere).geometry).toEqual(Solid.sphere({ radius: 1, segments: [64, 32] }));
        sphere.set({ radius: 3 } as never);
        expect(meshOf(sphere).geometry).toEqual(Solid.sphere({ radius: 3, segments: [64, 32] }));
    });

    it('leaves the ends of every turned or swept shape open where `capped` is false', () => {
        const points = [[1, 0, 0], [1, 2, 0]] as const;
        for (const [node, op] of [
            [new Sphere3D({ capped: false }), 'sphere'], [new Cylinder3D({ capped: false }), 'cylinder'], [new Cone3D({ capped: false }), 'cone'],
            [new Torus3D({ capped: false }), 'torus'], [new Lathe3D({ points, capped: false }), 'lathe'], [new Tube3D({ points, capped: false }), 'tube'],
        ] as const) {
            expect(Object.values((meshOf(node).geometry as Solid).toJSON().nodes)[0]).toMatchObject({ op, capped: false });
        }
    });

    it('keeps the geometry parameters and the material shorthand apart', () => {
        const op = meshOf(new Cylinder3D({ radius: 2, fill: 'tomato', roughness: 0.2 }));
        expect(op.geometry).toEqual(Solid.cylinder({ radius: 2, segments: 64 }));
        expect(op.material).toMatchObject({ type: 'lit', roughness: 0.2, fill: 'tomato' });
        expect(op.material).not.toHaveProperty('radius');
    });
});

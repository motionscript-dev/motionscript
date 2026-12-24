import { component3d, Env, Solid, Graphics3D, Mat } from '@motionscript/sdk';
import { facets, random, rod } from './realism-parts';

/** A gabled building on a 64-unit ground, with small things around it and trees further out. */
export const RealOutdoor = component3d({
    key: 'realOutdoor',
    render: (ctx) => {
        ctx.environment(Env.studio({ intensity: 0.5 }));
        const g3 = new Graphics3D();
        const plaster = Mat.standard({ color: '#d8c3a0', roughness: 0.9 });
        const trim = Mat.standard({ color: '#f1ece0', roughness: 0.6 });
        const roof = Mat.standard({ color: '#8d3f2d', roughness: 0.7 });
        const stone = Mat.standard({ color: '#9a968d', roughness: 0.85 });
        const metal = Mat.standard({ color: '#2c3036', metalness: 0.8, roughness: 0.35 });
        const wood = Mat.standard({ color: '#7a5330', roughness: 0.7 });
        const pane = Mat.standard({ color: '#1c2a36', metalness: 0.6, roughness: 0.08 });
        const box = (size: [number, number, number], position: [number, number, number], material = plaster) =>
            g3.box({ width: size[0], height: size[1], depth: size[2], position, material });

        g3.plane({ width: 64, height: 64, rotation: [-90, 0, 0], fill: { noise: 'fbm', scale: 0.25, colors: ['#5f7a3e', '#8a9a55'] }, roughness: 1 });
        box([22, 0.1, 18], [0, 0.05, 1], stone);
        box([3, 0.06, 20], [0, 0.04, 20], stone);

        // Walls, gables, roof slabs and chimney.
        box([14, 7, 9], [0, 3.5, -1]);
        for (const x of [-7, 7]) {
            const front: [number, number, number] = [x, 7, 3.5];
            const back: [number, number, number] = [x, 7, -5.5];
            const top: [number, number, number] = [x, 10.2, -1];
            g3.mesh(facets(x > 0 ? [front, back, top] : [back, front, top]), plaster);
        }
        const slope = Math.atan2(3.2, 4.5) * (180 / Math.PI);
        for (const side of [-1, 1]) {
            g3.box({ width: 15, height: 0.25, depth: 6.1, position: [0, 8.55, -1 + side * 2.4], rotation: [side * slope, 0, 0], material: roof });
        }
        box([1, 2.6, 1], [4, 10, -2.6], stone);
        box([1.2, 0.2, 1.2], [4, 11.4, -2.6], trim);

        // Windows with frames, mullions and sills on the front and right side.
        const front = (x: number, y: number) => {
            box([1.5, 1.8, 0.12], [x, y, 3.52], trim);
            box([1.26, 1.56, 0.04], [x, y, 3.59], pane);
            box([0.07, 1.56, 0.06], [x, y, 3.62], trim);
            box([1.26, 0.07, 0.06], [x, y, 3.62], trim);
            box([1.7, 0.12, 0.35], [x, y - 0.95, 3.65], stone);
        };
        for (const x of [-5.2, -2.7, 2.7, 5.2]) { front(x, 2.3); front(x, 5.3); }
        front(0, 5.3);
        for (const z of [-3.4, -1, 1.4]) {
            for (const y of [2.3, 5.3]) {
                box([0.12, 1.8, 1.5], [7.02, y, z], trim);
                box([0.04, 1.56, 1.26], [7.09, y, z], pane);
                box([0.06, 0.07, 1.26], [7.12, y, z], trim);
                box([0.35, 0.12, 1.7], [7.15, y - 0.95, z], stone);
            }
        }

        // Door, canopy on thin posts and steps.
        box([1.7, 2.9, 0.12], [0, 1.5, 3.52], trim);
        box([1.4, 2.6, 0.1], [0, 1.4, 3.58], wood);
        g3.sphere({ radius: 0.07, position: [0.45, 1.3, 3.68], fill: '#d9b14a', metalness: 1, roughness: 0.2 });
        box([3, 0.14, 1.8], [0, 3.3, 4.4], roof);
        for (const x of [-1.35, 1.35]) rod(g3, [x, 0.1, 5.15], [x, 3.25, 5.15], 0.07, metal);
        for (let i = 0; i < 3; i++) box([2.6 + i * 0.5, 0.12, 0.45], [0, 0.34 - i * 0.12, 3.9 + i * 0.4], stone);

        // Picket fence, bollards, a bench, crates, a lamp post, a bicycle and pebbles.
        const pickets = Array.from({ length: 80 }, (_, i) => -12 + i * 0.3).filter((x) => Math.abs(x) > 1.8);
        g3.instances(Solid.box({ width: 0.09, height: 1, depth: 0.05 }), trim, pickets.map((x) => ({ position: [x, 0.6, 10] as const })));
        for (const x of [-7, 7]) {
            box([10.3, 0.07, 0.04], [x * 0.99, 0.45, 9.95], trim);
            box([10.3, 0.07, 0.04], [x * 0.99, 0.9, 9.95], trim);
        }
        for (let i = 0; i < 6; i++) {
            const x = 9 + (i % 2) * 0.01;
            g3.cylinder({ radius: 0.14, height: 0.9, position: [x, 0.55, -3 + i * 2.1], material: metal });
            g3.sphere({ radius: 0.17, position: [x, 1.05, -3 + i * 2.1], material: metal });
        }
        for (const y of [0.65, 0.73]) box([2.4, 0.06, 0.24], [-5, y - 0.08, 5.8 + (y - 0.69) * 4], wood);
        for (const y of [1.0, 1.3]) box([2.4, 0.22, 0.06], [-5, y, 5.4], wood);
        for (const x of [-6.05, -3.95]) {
            for (const z of [5.45, 6.05]) rod(g3, [x, 0.1, z], [x, z < 5.6 ? 1.45 : 0.62, z], 0.04, metal);
        }
        box([1, 1, 1], [8.4, 0.6, 4.6], wood);
        g3.box({ width: 0.8, height: 0.8, depth: 0.8, position: [8.5, 1.5, 4.5], rotation: [0, 24, 0], material: wood });
        g3.box({ width: 0.9, height: 0.9, depth: 0.9, position: [9.6, 0.55, 5.1], rotation: [0, -14, 0], material: wood });
        rod(g3, [-9, 0, 6.5], [-9, 4.6, 6.5], 0.08, metal);
        rod(g3, [-9, 4.6, 6.5], [-8.1, 4.6, 6.5], 0.05, metal);
        g3.sphere({ radius: 0.28, position: [-8.1, 4.35, 6.5], fill: '#f3efd8', roughness: 0.3 });
        for (const x of [3.6, 5.3]) g3.torus({ radius: 0.55, thickness: 0.09, segments: [12, 64], position: [x, 0.7, 6.4], material: metal });
        const bike = Mat.standard({ color: '#1f6f9f', roughness: 0.3 });
        rod(g3, [3.6, 0.7, 6.4], [4.4, 0.65, 6.4], 0.035, bike);
        rod(g3, [4.4, 0.65, 6.4], [4.1, 1.35, 6.4], 0.035, bike);
        rod(g3, [4.1, 1.35, 6.4], [3.6, 0.7, 6.4], 0.035, bike);
        rod(g3, [4.4, 0.65, 6.4], [5.05, 1.35, 6.4], 0.035, bike);
        rod(g3, [4.1, 1.3, 6.4], [5.05, 1.35, 6.4], 0.035, bike);
        rod(g3, [5.3, 0.7, 6.4], [4.98, 1.55, 6.4], 0.035, bike);
        const next = random(11);
        g3.instances(
            Solid.polyhedron({ shape: "icosahedron", radius: 0.16 }),
            Mat.standard({ color: '#857f74', roughness: 0.9, shading: 'flat' }),
            Array.from({ length: 90 }, () => {
                const size = 0.5 + next() * 1.2;
                return { position: [-11 + next() * 22, 0.1 + size * 0.06, 10.4 + next() * 2] as const, rotation: [next() * 360, next() * 360, 0] as const, scale: [size, size * 0.6, size] as const };
            }),
        );

        // Shrubs in pots by the door, and trees further out than the sun is placed.
        const leaves = Mat.standard({ color: '#3f6b32', roughness: 0.85, shading: 'flat' });
        for (const x of [-2.2, 2.2]) {
            g3.cylinder({ radius: [0.42, 0.3], height: 0.6, position: [x, 0.4, 4.3], material: roof });
            g3.polyhedron({ shape: 'icosahedron', radius: 0.55, segments: 2, position: [x, 1.15, 4.3], material: leaves });
        }
        const tree = (x: number, z: number, s: number) => {
            g3.cylinder({ radius: [0.18 * s, 0.3 * s], height: 2.4 * s, position: [x, 1.2 * s, z], material: wood });
            for (const [dx, dy, dz, r] of [[0, 3.4, 0, 1.6], [0.9, 2.9, 0.3, 1], [-0.8, 3, -0.4, 1.1], [0.1, 4.5, 0.1, 1]] as const) {
                g3.polyhedron({ shape: 'icosahedron', radius: r * s, segments: 2, position: [x + dx * s, dy * s, z + dz * s], material: leaves });
            }
        };
        tree(-14, 4, 1.3); tree(-17, -8, 1.6); tree(15, -6, 1.4); tree(20, 8, 1.1); tree(-23, 13, 1); tree(11, -15, 1.7); tree(-9, -19, 1.3); tree(24, -18, 1.5);

        ctx.draw(g3);
    },
});

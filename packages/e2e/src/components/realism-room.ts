import { component3d, Env, Solid, Graphics3D, Mat } from '@motionscript/sdk';
import { profile, random, rod } from './realism-parts';

/**
 * A room open toward the camera: a red left wall, a right wall with a window the
 * sun comes through, a ceiling, a table and a chair on thin legs.
 */
export const RealRoom = component3d({
    key: 'realRoom',
    render: (ctx) => {
        ctx.environment(Env.studio({ intensity: 0.35 }));
        const g3 = new Graphics3D();
        const paint = Mat.standard({ color: '#e8e4dc', roughness: 0.92 });
        const red = Mat.standard({ color: '#c22a1f', roughness: 0.85 });
        const wood = Mat.standard({ color: '#8a5a34', roughness: 0.45 });
        const dark = Mat.standard({ color: '#2b2c30', roughness: 0.5 });
        const trim = Mat.standard({ color: '#f2efe8', roughness: 0.4 });
        const box = (size: [number, number, number], position: [number, number, number], material = paint) =>
            g3.box({ width: size[0], height: size[1], depth: size[2], position, material });

        // Shell. The window opening is y 1–2.6, z -1.4–0.8 in the right wall.
        box([8.4, 0.2, 7.2], [0, -0.12, -0.1], wood);
        const next = random(7);
        g3.instances(
            Solid.box({ width: 0.395, height: 0.03, depth: 7 }),
            Mat.standard({ color: '#ffffff', roughness: 0.38 }),
            Array.from({ length: 20 }, (_, i) => ({ position: [-3.8 + i * 0.4, -0.015, 0] as const })),
            { colors: Array.from({ length: 20 }, () => (['#a9784a', '#9c6c41', '#b58556', '#946238'] as const)[Math.floor(next() * 4)]!) },
        );
        box([8.4, 3.4, 0.2], [0, 1.7, -3.6]);
        box([0.2, 3.4, 7], [-4.1, 1.7, 0], red);
        box([0.2, 1, 7], [4.1, 0.5, 0]);
        box([0.2, 0.8, 7], [4.1, 3, 0]);
        box([0.2, 1.6, 2.1], [4.1, 1.8, -2.45]);
        box([0.2, 1.6, 2.7], [4.1, 1.8, 2.15]);
        box([8.4, 0.2, 7.2], [0, 3.5, -0.1]);
        box([8, 0.12, 0.03], [0, 0.06, -3.48], trim);
        box([0.03, 0.12, 6.96], [-3.98, 0.06, 0], trim);

        // Window frame, mullions and sill.
        for (const y of [1.03, 1.8, 2.57]) box([0.08, 0.06, 2.2], [4.04, y, -0.3], trim);
        for (const z of [-1.37, -0.67, 0.07, 0.77]) box([0.07, 1.6, 0.05], [4.04, 1.8, z], trim);
        box([0.35, 0.05, 2.4], [3.9, 0.98, -0.3], trim);

        // Rug, picture and a shelf.
        box([3.6, 0.02, 2.6], [0.4, 0.012, -0.7], Mat.standard({ color: '#d9cfb8', roughness: 1 }));
        box([1.8, 1.2, 0.06], [-1.2, 2, -3.46], dark);
        box([1.62, 1.02, 0.02], [-1.2, 2, -3.42], Mat.standard({ color: '#3d74a8', roughness: 0.3 }));
        box([1.8, 0.05, 0.3], [1.9, 1.7, -3.35], wood);
        for (let i = 0; i < 9; i++) {
            const height = 0.28 + next() * 0.16;
            box([0.07, height, 0.2], [1.2 + i * 0.085, 1.725 + height / 2, -3.35], Mat.standard({ color: (['#2f5d50', '#b9472f', '#d8a13a', '#34405c'] as const)[i % 4]!, roughness: 0.6 }));
        }

        // Table.
        box([2.2, 0.06, 1.2], [0.6, 0.76, -0.7], wood);
        for (const x of [-0.4, 1.6]) for (const z of [-1.2, -0.2]) rod(g3, [x, 0, z], [x, 0.73, z], 0.028, dark);
        g3.lathe({
            points: profile([0, 0], [0.1, 0], [0.17, 0.12], [0.15, 0.26], [0.06, 0.34], [0.075, 0.4], [0.06, 0.4], [0.045, 0.34], [0, 0.34]),
            segments: 64, position: [0.1, 0.79, -0.8], fill: '#f1ede4', roughness: 0.15,
        });
        for (let i = 0; i < 5; i++) {
            const lean = (next() - 0.5) * 0.3;
            rod(g3, [0.1, 1.1, -0.8], [0.1 + lean, 1.55 + next() * 0.2, -0.8 + (next() - 0.5) * 0.25], 0.006, Mat.standard({ color: '#4d6b3a', roughness: 0.7 }));
        }
        box([0.42, 0.05, 0.3], [1.15, 0.815, -0.55], Mat.standard({ color: '#2f5d50', roughness: 0.6 }));
        box([0.38, 0.05, 0.27], [1.14, 0.866, -0.56], Mat.standard({ color: '#d8a13a', roughness: 0.6 }));
        g3.sphere({ radius: 0.09, position: [0.62, 0.88, -0.45], fill: '#c9481f', roughness: 0.35 });
        g3.cylinder({ radius: 0.07, height: 0.14, position: [0.95, 0.96, -0.55], fill: '#3b5f8a', roughness: 0.2 });

        // Chair, turned a little away from the table.
        const seat = (x: number, z: number): [number, number] => {
            const a = 0.45;
            return [-1.35 + x * Math.cos(a) + z * Math.sin(a), 0.1 - x * Math.sin(a) + z * Math.cos(a)];
        };
        g3.box({ width: 0.56, height: 0.05, depth: 0.54, cornerRadius: 0.02, position: [-1.35, 0.47, 0.1], rotation: [0, 25.8, 0], material: wood });
        for (const x of [-0.23, 0.23]) {
            for (const z of [-0.22, 0.22]) {
                const [px, pz] = seat(x, z);
                rod(g3, [px, 0, pz], [px, z > 0 ? 1.12 : 0.45, pz], 0.022, dark);
            }
        }
        for (const y of [0.74, 0.92, 1.1]) {
            const [ax, az] = seat(-0.23, 0.22);
            const [bx, bz] = seat(0.23, 0.22);
            rod(g3, [ax, y, az], [bx, y, bz], 0.018, wood);
        }

        // A floor lamp in the back corner: thin pole, small shade.
        rod(g3, [-3.3, 0, -2.9], [-3.3, 1.9, -2.9], 0.02, dark);
        g3.cylinder({ radius: 0.18, height: 0.03, position: [-3.3, 0.015, -2.9], material: dark });
        g3.cone({ radius: 0.32, height: 0.36, capped: false, position: [-3.3, 2.02, -2.9], fill: '#e9dcc0', roughness: 0.8, faces: 'both' });

        ctx.draw(g3);
    },
});

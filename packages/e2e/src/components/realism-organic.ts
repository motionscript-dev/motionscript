import { component3d, Env, Geo, Graphics3D, Mat } from '@motionscript/sdk';
import { curvedProfile, profile, rod } from './realism-parts';

/** A leaf's blade: its outline is the mesh, its veins are vertex colours. */
const BLADE = Geo.parametric({
    segments: [240, 240],
    vertex: (v, u) => {
        const half = 0.78 * Math.sin(Math.PI * Math.pow(u, 0.75)) ** 0.9;
        const x = (v - 0.5) * 2 * half;
        return [x, u * 2.3, 0.28 * x * x - 0.3 * u * u];
    },
    color: (v, u) => {
        const across = Math.abs(v - 0.5);
        const side = (u * 11 - across * 8) % 1;
        if (across < 0.012) return '#c9d58a';
        return side > 0 && side < 0.12 && across < 0.42 ? '#94b455' : '#4f8a2c';
    },
    computeNormals: true,
    revision: 1,
});

/** A candle, a thin leaf lit from behind, a stone and fruit on a slate. */
export const RealOrganic = component3d({
    key: 'realOrganic',
    render: (ctx) => {
        ctx.environment(Env.studio({ intensity: 0.2 }));
        const g3 = new Graphics3D();

        g3.box({ width: 14, height: 0.3, depth: 7, cornerRadius: 0.05, position: [0, -0.15, 0], fill: { noise: 'fbm', scale: 1.5, colors: ['#23262b', '#3a3e45'] }, roughness: 0.6 });
        g3.plane({ width: 24, height: 12, position: [0, 4, -3.6], fill: '#14171d', roughness: 1 });

        // Candle: a wax column with a sunken top and drips, a wick and a flame that carries a lamp.
        const wax = Mat.lit({ fill: '#f3e7c9', roughness: 0.42, subsurface: { color: '#ffeed2', radius: 0.45 } });
        g3.lathe({
            points: profile([0, 0], [0.58, 0], [0.6, 0.05], [0.57, 1.7], [0.55, 1.82], [0.5, 1.86], [0.44, 1.82], [0.3, 1.73], [0, 1.71]),
            segments: 96, position: [-0.6, 0, -0.2], material: wax,
        });
        for (const [a, length] of [[20, 0.5], [75, 0.24], [-50, 0.8], [140, 0.4]] as const) {
            const x = -0.6 + Math.sin((a * Math.PI) / 180) * 0.565;
            const z = -0.2 + Math.cos((a * Math.PI) / 180) * 0.565;
            g3.capsule({ radius: 0.055, height: length, position: [x, 1.78 - length / 2, z], material: wax });
            g3.sphere({ radius: 0.075, position: [x, 1.76 - length, z], material: wax });
        }
        g3.tube({ points: [{ x: -0.6, y: 1.71, z: -0.2 }, { x: -0.59, y: 1.86, z: -0.2 }, { x: -0.55, y: 1.96, z: -0.2 }], radius: 0.018, fill: '#1a1410', roughness: 1 });
        g3.lathe({
            points: profile([0, 0], [0.07, 0.04], [0.1, 0.13], [0.085, 0.23], [0.045, 0.34], [0, 0.46]),
            segments: 48, position: [-0.57, 1.9, -0.2], fill: '#201000', emission: '#ffb04a', emissionStrength: 5, shadow: false,
        });

        // Leaf, standing in a small clay holder.
        g3.mesh(BLADE, Mat.lit({ fill: '#ffffff', vertexColors: true, roughness: 0.55, faces: 'both', subsurface: { color: '#d8f06a', radius: 0.02 } }), { position: [1.7, 0.45, -0.5], rotation: [0, -14, -9] });
        rod(g3, [1.66, 0.12, -0.5], [1.7, 0.5, -0.5], 0.035, Mat.lit({ fill: '#6f8a3a', roughness: 0.7 }));
        g3.cylinder({ radius: [0.24, 0.3], height: 0.24, segments: [48, 1], position: [1.66, 0.12, -0.5], fill: '#8b5a42', roughness: 0.8 });

        // Stone: a sphere pushed about by noise, squashed.
        g3.sphere({
            radius: 0.72, segments: 192, position: [-2.45, 0.46, 0.35], scale: [1.2, 0.68, 0.95],
            fill: { noise: 'fbm', scale: 3, colors: ['#57534d', '#a59f93'] },
            material: { maps: { height: { noise: 'fbm', scale: 1.6, octaves: 5 }, normal: { noise: 'cells', scale: 14 } }, relief: { height: 0.28, normal: 0.02 } }, roughness: 0.85,
        });

        // Fruit: an apple with a stalk, a lemon and grapes.
        g3.lathe({
            points: curvedProfile([0, 0.09], [0.12, 0.02], [0.3, 0], [0.47, 0.14], [0.55, 0.4], [0.53, 0.66], [0.42, 0.84], [0.25, 0.91], [0.11, 0.87], [0, 0.8]),
            segments: 96, position: [0.45, 0, 0.85],
            material: Mat.lit({ fill: '#b3231c', roughness: 0.28, coat: { amount: 0.6, roughness: 0.12 } }),
        });
        g3.tube({ points: [{ x: 0.45, y: 0.8, z: 0.85 }, { x: 0.47, y: 0.98, z: 0.85 }, { x: 0.55, y: 1.1, z: 0.85 }], radius: 0.022, fill: '#4a3018', roughness: 0.9 });
        g3.sphere({ radius: 0.33, segments: 96, position: [-0.85, 0.3, 1.25], scale: [1.35, 0.95, 0.95], rotation: [0, 28, 0], fill: '#e9c32b', roughness: 0.38, material: { maps: { normal: { noise: 'cells', scale: 22 } }, relief: { normal: 0.006 } } });
        const grape = Mat.lit({ fill: '#6b3170', roughness: 0.25, subsurface: { color: '#ff5f7d', radius: 0.15 } });
        for (const [x, y, z] of [[0, 0, 0], [0.22, 0, 0.05], [0.11, 0, 0.21], [-0.1, 0, 0.18], [0.11, 0.17, 0.07], [0.33, 0, 0.2], [0.02, 0.16, 0.14]] as const) {
            g3.sphere({ radius: 0.125, segments: 32, position: [1.35 + x, 0.125 + y, 0.9 + z], material: grape });
        }

        ctx.draw(g3);
    },
});

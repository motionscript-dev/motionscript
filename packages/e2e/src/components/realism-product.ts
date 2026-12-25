import { component3d, Env, Solid, Graphics3D, Mat, type MaterialLayer3D, Types } from '@motionscript/sdk';
import { curvedProfile, profile, rod } from './realism-parts';

const WEAR: MaterialLayer3D[] = [
    { where: 'creases', width: 0.06, changes: [{ slot: 'color', color: '#3d342b', amount: 0.8 }, { slot: 'roughness', to: 0.95 }] },
    { where: 'edges', width: 0.03, spread: 0.4, height: -0.0004, changes: [{ slot: 'color', color: '#a3a29e' }, { slot: 'metal' }, { slot: 'roughness', to: 0.4 }] },
];

/** Polished metal, brushed metal, glass and glossy plastic on a table. */
export const RealProduct = component3d({
    key: 'realProduct',
    /** Edges that show the metal and dirt in the creases of the table, the canister and the speaker. */
    state: { worn: Types.boolean(false) },
    render: (ctx, { worn }) => {
        const g3 = new Graphics3D();
        const wear = worn ? { layers: WEAR } : {};

        g3.box({ width: 18, height: 0.4, depth: 9, cornerRadius: 0.06, position: [0, -0.2, 0], fill: '#4a3628', roughness: 0.3, material: { maps: { roughness: { noise: 'fbm', scale: 2 } }, ...wear } });
        g3.plane({ width: 30, height: 14, position: [0, 5, -4.6], fill: '#3a3f47', roughness: 0.9 });

        // Polished metal: a turned chrome vase, a chrome ball and a gold ring.
        const chrome = Mat.lit({ fill: '#e6e8ea', metalness: 1, roughness: 0.04 });
        g3.lathe({
            points: curvedProfile([0, 0], [0.5, 0], [0.55, 0.05], [0.8, 0.5], [0.82, 0.9], [0.6, 1.4], [0.3, 1.8], [0.26, 2.2], [0.4, 2.55], [0.36, 2.58], [0.22, 2.25], [0, 2.25]),
            segments: 96, material: chrome, position: [-4.1, 0, -0.4],
        });
        g3.sphere({ radius: 0.62, segments: 96, position: [-2.5, 0.62, 1.4], material: chrome });
        g3.torus({ radius: 0.42, thickness: 0.16, segments: [32, 96], position: [-4.2, 0.08, 1.7], rotation: [90, 0, 0], fill: '#e8b866', metalness: 1, roughness: 0.15 });

        // Brushed metal: a canister with a knurled lid, and a flat plate; the grain runs around, so the light stands up in stripes.
        const brushed = Mat.lit({ fill: '#b9bec4', metalness: 1, roughness: 0.38, brushed: { amount: 0.9, angle: 90 } });
        const canister = { ...brushed, ...wear };
        g3.cylinder({ radius: 0.72, height: 1.7, segments: [96, 1], position: [-1.2, 0.85, -0.7], material: canister });
        g3.cylinder({ radius: 0.75, height: 0.28, segments: [96, 1], position: [-1.2, 1.84, -0.7], material: brushed });
        g3.sphere({ radius: 0.14, position: [-1.2, 2.04, -0.7], material: chrome });
        g3.instances(
            Solid.box({ width: 0.02, height: 0.24, depth: 0.02 }),
            brushed,
            Array.from({ length: 90 }, (_, i) => {
                const a = (i / 90) * Math.PI * 2;
                return { position: [-1.2 + Math.sin(a) * 0.757, 1.84, -0.7 + Math.cos(a) * 0.757] as const, rotation: [0, i * 4, 0] as const };
            }),
        );
        g3.box({ width: 1.3, height: 0.06, depth: 0.9, cornerRadius: 0.03, position: [-1.1, 0.04, 1.3], rotation: [0, 18, 0], material: brushed });

        // Glass: a tumbler and a bottle with real walls, in front of coloured bars to show refraction.
        const glass = Mat.lit({ fill: '#ffffff', roughness: 0.02, glass: { thickness: 0.12 } });
        g3.lathe({
            points: profile([0, 0], [0.52, 0], [0.56, 0.04], [0.68, 1.55], [0.66, 1.58], [0.63, 1.55], [0.51, 0.18], [0.46, 0.14], [0, 0.14]),
            segments: 96, material: glass, position: [1.1, 0, 0.9],
        });
        g3.lathe({
            points: profile([0, 0], [0.55, 0], [0.6, 0.06], [0.6, 1.6], [0.52, 1.95], [0.2, 2.3], [0.18, 2.85], [0.22, 2.9], [0.2, 2.96], [0.12, 2.94]),
            segments: 96, capped: false, material: Mat.lit({ fill: '#bfe8d2', roughness: 0.03, glass: { amount: 0.95, thickness: 0.5, tint: '#5fbf8f', tintDepth: 1.5 } }),
            position: [2.3, 0, -0.8],
        });
        g3.sphere({ radius: 0.42, segments: 64, position: [0.1, 0.42, 1.7], material: glass });
        ['#d8453a', '#f0b43c', '#3fa66b', '#3b72d0', '#8b54c2'].forEach((fill, i) =>
            rod(g3, [0.55 + i * 0.3, 0, -0.55], [0.55 + i * 0.3, 1.9, -0.55], 0.06, Mat.lit({ fill: fill, roughness: 0.5 })),
        );

        // Glossy plastic: a speaker block, a ring and a capsule.
        const red = Mat.lit({ fill: '#c3202a', roughness: 0.22, coat: { roughness: 0.04 }, ...wear });
        g3.box({ width: 1.3, height: 1.3, depth: 1, cornerRadius: 0.28, position: [3.9, 0.65, -0.2], rotation: [0, -24, 0], material: red });
        g3.cylinder({ radius: 0.36, height: 0.08, segments: [64, 1], position: [3.69, 0.65, 0.29], rotation: [90, 0, 24], fill: '#111214', roughness: 0.2 });
        g3.torus({ radius: 0.48, thickness: 0.3, segments: [32, 96], position: [3.0, 0.15, 1.6], rotation: [90, 0, 0], fill: '#1d5fd1', roughness: 0.12 });
        g3.capsule({ radius: 0.24, height: 0.9, segments: [48, 16], position: [4.6, 0.24, 1.2], rotation: [0, 35, 90], fill: '#f2c230', roughness: 0.14 });
        g3.sphere({ radius: 0.34, segments: 64, position: [5.0, 0.34, -0.6], fill: '#f4f2ec', roughness: 0.1 });

        ctx.draw(g3);
    },
});

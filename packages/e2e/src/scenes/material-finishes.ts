import { Box3D, Canvas3D, Plane3D, Sphere3D, type MaterialOptions3D } from '@motionscript/sdk';
import { AROUND, THICKNESS } from '../components/material-pictures';
import { cmd, createRef, easeInOut, el, scene } from '../doc';
import { holdTail } from './_lib';

const FINISHES: Array<Record<string, unknown> & { material?: MaterialOptions3D }> = [
    { fill: '#b3202a', roughness: 0.6, material: { coat: { roughness: 0.05 } } },
    { fill: '#b3202a', roughness: 0.6, material: { coat: { amount: 0.6, roughness: 0.45 } } },
    { fill: '#28408c', material: { sheen: { amount: 0.9, color: '#cfd8ff', roughness: 0.4 } } },
    { fill: '#ffffff', roughness: 0.02, material: { glass: { thickness: 0 }, ior: 1.5 } },
    { fill: '#ffffff', roughness: 0.05, material: { glass: { amount: 0.95, thickness: 1.2, tint: '#4fc08a', tintDepth: 0.8 }, ior: 1.45 } },
    { fill: '#ffffff', roughness: 0.35, material: { glass: { thickness: 0.6, tint: '#ffb45e' } } },
    { fill: '#c9ced4', metalness: 1, roughness: 0.35, material: { brushed: { amount: 0.95, angle: 90 } } },
    { fill: '#c9ced4', metalness: 1, roughness: 0.3, material: { brushed: { amount: 0.9, map: AROUND }, maps: { repeat: [4, 2] } } },
    { fill: '#101116', roughness: 0.08, material: { film: { amount: 1, thickness: [150, 700], ior: 1.4, map: THICKNESS } } },
    { fill: '#6b4a2f', roughness: 0.25, material: { ior: 2.4 } },
    { fill: '#6b4a2f', roughness: 0.25, material: { environment: 0.25 } },
];

const ball = createRef();

/** Each finish of a lit material once, on a floor that mirrors them; the last ball gains a coat, a sheen and a film it did not have. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 90, elevation: 16, distance: 11.5, fov: 36, target: [0, 0.9, 0], shadows: { quality: 'high' },
        lights: [{ type: 'sun', intensity: 0.48, orbit: 125, elevation: 50 }],
        environment: { type: 'studio', intensity: 1, background: true, blur: 0.5 },
        children: [
            el(Plane3D, { width: 14, height: 7, rotation: [-90, 0, 0], fill: '#33363c', roughness: 0.12, material: { mirror: { amount: 0.8, fade: 1.5 } } }),
            el(Box3D, { width: 12, height: 0.35, depth: 0.1, position: [0, 0.6, -2.6], fill: '#e8b23a', roughness: 0.6 }),
            ...[...FINISHES, { fill: '#8c2f55', roughness: 0.7 }].map((finish, i) => el(Sphere3D, {
                radius: 0.7, segments: 64, position: [(i % 6 - 2.5) * 1.65, i < 6 ? 2.35 : 0.75, i < 6 ? -0.6 : 0.6], ...(i === FINISHES.length && { ref: ball }), ...finish,
            })),
        ],
    }));
}, [() => cmd(ball, 'materialTo', { coat: { roughness: 0.1 }, sheen: { color: '#ffd0e0' }, film: { thickness: 420 } }, 1.4, easeInOut('quad')), holdTail(1.4)]);

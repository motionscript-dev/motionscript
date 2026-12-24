import { Box3D, Canvas3D, Sphere3D, type MaterialLayer3D } from '@motionscript/sdk';
import { cmd, createRef, easeInOut, el, scene } from '../doc';
import { holdTail } from './_lib';

// Masks drawn by scripts/layer-pictures.mjs.
const wear: MaterialLayer3D = {
    name: 'Worn rim', where: 'rim', spread: 0.7, pattern: 'picture', picture: 'scratches.png', scale: 1,
    changes: [{ slot: 'color', color: '#d4d7dd' }, { slot: 'metal' }],
};
const dirt: MaterialLayer3D = {
    name: 'Dirt', where: 'bottom', spread: 0.6, pattern: 'noise', scale: 3,
    changes: [{ slot: 'color', color: '#3a2a1c', amount: 0.9 }, { slot: 'roughness', amount: 0.8 }],
};
const prints: MaterialLayer3D = {
    name: 'Fingerprints', where: 'facing', spread: 0.9, pattern: 'picture', picture: 'smudges.png',
    changes: [{ slot: 'color', color: '#b4bcc8', amount: 0.22 }, { slot: 'roughness', amount: 1 }],
};
const all = [prints, wear, dirt];
const faded = all.map((l) => ({ ...l, strength: 0 }));

const PAINT = { fill: '#1d3a66', roughness: 0.06 } as const;
const sphere = createRef();
const box = createRef();

/** A material's layer stack over a glossy blue paint: a worn rim, dirt, fingerprints, one a column, then all three, fading in over the base. Spheres above, rounded boxes below. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    const columns: [number, readonly MaterialLayer3D[]][] = [[-3.45, [wear]], [-1.15, [dirt]], [1.15, [prints]]];
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 90, elevation: 8, zoom: 10, fov: 40, target: [0, 0, 0], shadows: 'medium',
        lights: [{ type: 'sun', intensity: 2, orbit: 120, elevation: 40, shadow: true }],
        environment: { type: 'image', src: 'room.hdr', background: true, blur: 0.3 },
        children: [
            ...columns.flatMap(([x, layers]) => [
                el(Sphere3D, { radius: 0.9, position: [x, 1.15, 0], ...PAINT, material: { layers } }),
                el(Box3D, { width: 1.35, height: 1.35, depth: 1.35, cornerRadius: 0.12, position: [x, -1.15, 0], rotation: [20, 35, 0], ...PAINT, material: { layers } }),
            ]),
            el(Sphere3D, { ref: sphere, radius: 0.9, position: [3.45, 1.15, 0], ...PAINT, material: { layers: faded } }),
            el(Box3D, { ref: box, width: 1.35, height: 1.35, depth: 1.35, cornerRadius: 0.12, position: [3.45, -1.15, 0], rotation: [20, 35, 0], ...PAINT, material: { layers: faded } }),
        ],
    }));
}, [[() => cmd(sphere, 'materialTo', { layers: all }, 1.4, easeInOut()), () => cmd(box, 'materialTo', { layers: all }, 1.4, easeInOut())], holdTail(1.4)]);

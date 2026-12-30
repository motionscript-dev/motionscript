import { Box3D, Canvas3D, Sphere3D, type MaterialLayer3D } from '@motionscript/sdk';
import { cmd, createRef, easeInOut, el, scene } from '../doc';
import { holdTail } from './_lib';

// Masks drawn by scripts/layer-pictures.mjs.
const wear: MaterialLayer3D = {
    name: 'Worn rim', mask: [{ type: 'rim', spread: 0.7 }, { type: 'picture', picture: 'scratches.png', scale: 1 }], material: { fill: '#d4d7dd', metalness: 1, roughness: 0.25 },
};
const dirt: MaterialLayer3D = {
    name: 'Dirt', mask: [{ type: 'bottom', spread: 0.6 }, { type: 'noise', scale: 3 }], material: { fill: '#3a2a1c', roughness: 0.85 },
};
const prints: MaterialLayer3D = {
    name: 'Fingerprints', mask: [{ type: 'facing', spread: 0.9 }, { type: 'picture', picture: 'smudges.png' }], material: { roughness: 0.6 },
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
        width: 960, height: 540, orbit: 90, elevation: 8, distance: 10, fov: 40, target: [0, 0, 0],
        lights: [{ type: 'sun', intensity: 0.64, orbit: 120, elevation: 40 }],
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

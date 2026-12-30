import { Box3D, Canvas3D, Line3D, Mat, Mesh3D, Plane3D, Points3D, Solid, Sphere3D, Sprite3D, type MaterialOptions3D } from '@motionscript/sdk';
import { BANDS, HOLES, LETTER } from '../components/material-pictures';
import { cmd, createRef, easeInOut, el, scene } from '../doc';
import { holdTail } from './_lib';

const knot = createRef();

const KNOT = Solid.torusKnot({ radius: 0.38, thickness: 0.26, segments: [128, 24] });
const KNOTS: Array<Record<string, unknown> & { material?: MaterialOptions3D }> = [
    { fill: '#e2574c', material: { lighting: { type: 'unlit' } } },
    { fill: '#e2574c', material: { lighting: { type: 'toon' } } },
    { fill: '#e2574c', material: { lighting: { type: 'toon', ramp: BANDS } } },
    { fill: '#e2574c', roughness: 0.5, segments: [48, 8], material: { flat: true } },
    { fill: '#9fd0ff', segments: [48, 8], material: { lighting: { type: 'unlit' }, wireframe: true } },
    { fill: '#e2574c', emission: '#ff7a5c', material: { toneMapped: false } },
];

/** A quad whose corners have colours of their own. */
const QUAD = {
    type: 'buffer', position: [-0.6, -0.6, 0, 0.6, -0.6, 0, 0.6, 0.6, 0, -0.6, 0.6, 0], index: [0, 1, 2, 0, 2, 3],
    normal: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], color: [1, 0.1, 0.1, 0.1, 1, 0.1, 0.1, 0.2, 1, 1, 0.9, 0.1],
} as const;
const CLOUD = { type: 'buffer', position: Array.from({ length: 36 }, (_, i) => [(i % 6) * 0.22 - 0.55, Math.floor(i / 6) * 0.22 - 0.55, ((i * 7) % 5) * 0.06]).flat() } as const;

const at = (i: number, row: number, z = 0): [number, number, number] => [(i - 3.5) * 1.35, [1.7, 0, -1.65][row]!, z];

/** The drawn ways to shade a surface, how surfaces meet what is behind them, and the materials that are not surfaces. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 90, elevation: 4, distance: 11.5, fov: 36, target: [0, 0, 0], shadows: { quality: 'high' },
        lights: [{ type: 'sun', intensity: 0.64, orbit: 60, elevation: 40 }, { type: 'ambient', intensity: 0.13 }],
        children: [
            el(Plane3D, { width: 16, height: 8, position: [0, 0, -1.6], fill: '#6d737d', roughness: 0.9 }),
            ...KNOTS.map((look, i) => el(Mesh3D, { geometry: KNOT, position: at(i, 0), ...look })),
            el(Mesh3D, { geometry: Solid.torusKnot({ radius: 0.38, thickness: 0.26 }), material: Mat.normal(), position: at(6, 0) }),
            el(Mesh3D, { geometry: Solid.torusKnot({ radius: 0.38, thickness: 0.26 }), material: Mat.depth(), position: at(7, 0) }),

            // Over a striped board, each its own way: added, taken away, multiplied, faded, through it, and never hidden.
            ...[0, 1, 2, 3, 4, 5].map((i) => el(Box3D, { width: 1.2, height: 0.35, depth: 0.1, position: at(i, 1, -0.6), fill: '#d8c24a', material: { lighting: { type: 'unlit' } } })),
            el(Sphere3D, { radius: 0.5, position: at(0, 1), fill: '#3a5a8c', material: { lighting: { type: 'unlit' }, blend: 'additive' } }),
            el(Sphere3D, { radius: 0.5, position: at(1, 1), fill: '#3a5a8c', material: { lighting: { type: 'unlit' }, blend: 'subtractive' } }),
            el(Sphere3D, { radius: 0.5, position: at(2, 1), fill: '#7fb0ff', material: { lighting: { type: 'unlit' }, blend: 'multiply' } }),
            el(Sphere3D, { radius: 0.5, position: at(3, 1), fill: '#7fb0ff', opacity: 0.5, roughness: 0.2, material: { depthWrite: true } }),
            el(Sphere3D, { radius: 0.5, position: at(4, 1), fill: '#7fb0ff', roughness: 0.4, material: { faces: 'back' } }),
            el(Box3D, { width: 0.4, height: 0.9, depth: 0.4, position: at(5, 1, -2), fill: '#7fb0ff', material: { depthTest: false, transparent: true } }),
            el(Plane3D, { width: 1.1, height: 1.1, position: at(6, 1), fill: '#c94f4f', material: { maps: { opacity: HOLES, repeat: 3 }, faces: 'both', blend: 'none', alphaTest: 0.5 } }),
            el(Plane3D, { width: 1.1, height: 1.1, position: at(7, 1), fill: '#444b57' }),
            el(Plane3D, { width: 0.8, height: 0.8, position: at(7, 1), fill: '#7fd08a', material: { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 } }),

            el(Mesh3D, { geometry: QUAD, material: { lighting: { type: 'unlit' } }, position: at(0, 2) }),
            el(Points3D, { geometry: CLOUD, material: Mat.points({ color: '#ffd9a0', size: 0.16, map: HOLES, alphaTest: 0.5 }), position: at(1, 2) }),
            el(Points3D, { geometry: CLOUD, material: Mat.points({ color: '#9fd0ff', size: 6, sizeAttenuation: false }), position: at(2, 2) }),
            el(Line3D, { points: [[-0.5, -0.5, 0], [0, 0.5, 0], [0.5, -0.5, 0]], closed: true, material: Mat.lineBasic({ color: '#ffffff' }), position: at(3, 2) }),
            el(Line3D, { points: [[-0.5, -0.5, 0], [0, 0.5, 0], [0.5, -0.5, 0]], closed: true, material: Mat.lineDashed({ color: '#ffd24a', dashSize: 0.14, gapSize: 0.08 }), position: at(4, 2) }),
            el(Sprite3D, { material: Mat.sprite({ map: LETTER, rotation: 15 }), position: at(5, 2) }),
            el(Plane3D, { width: 1.2, height: 1.2, position: at(6, 2, -1.2), rotation: [0, 0, 0], fill: '#e9e4d8', material: { lighting: { type: 'unlit' } } }),
            // Hidden, or it would cover the last knot.
            el(Box3D, { width: 1.4, height: 1.4, depth: 0.1, position: at(7, 2, 1), fill: '#ffffff', material: { visible: false } }),
            el(Mesh3D, { geometry: Solid.plane({ width: 1.2, height: 1.2 }), material: Mat.shadow({ color: '#3a1f6b', opacity: 0.8 }), position: at(6, 2, -1.15) }),
            el(Sphere3D, { radius: 0.28, position: at(6, 2, -0.4), fill: '#e2574c' }),
            el(Mesh3D, { ref: knot, geometry: KNOT, position: at(7, 2), fill: '#e2574c', roughness: 0.3 }),
        ],
    }));
}, [() => cmd(knot, 'to', { fill: '#4a90e2', roughness: 1, opacity: 0.4 }, 1.4, easeInOut('quad')), holdTail(1.4)]);

import { Box3D, Canvas3D, Plane3D, Sphere3D, type MaterialMaps3D, type MaterialOptions3D } from '@motionscript/sdk';
import { DOMES, GLOW, HILL, HOLES, LETTER, METALNESS, OCCLUSION, ORM, ROUGHNESS } from '../components/material-pictures';
import { cmd, createRef, easeInOut, el, scene } from '../doc';
import { holdTail } from './_lib';

const turning = createRef();
const TILES: MaterialMaps3D = { color: LETTER, size: 0.5 };

/** What each object is made of: the first row on boxes, the second on balls. */
const BOXES: Array<Record<string, unknown> & { material?: MaterialOptions3D }> = [
    { material: { maps: TILES } },
    { fill: '#9cc7ff', material: { maps: { color: LETTER, repeat: [2, 1], offset: [0.25, 0], rotation: 20 } } },
    { fill: '#b9a58c', roughness: 0.6, material: { maps: { normal: DOMES, size: 0.5 }, relief: { normal: 0.8 } } },
    { fill: '#d9b36a', material: { maps: { orm: ORM, size: 0.75 }, relief: { occlusion: 0.9 } } },
    { fill: '#d9b36a', material: { maps: { occlusion: OCCLUSION, roughness: ROUGHNESS, metalness: METALNESS, size: 0.5 } } },
    { fill: '#5b6470', roughness: 0.7, parts: { front: { fill: '#ffffff', maps: TILES }, top: { fill: '#e2574c' } } },
];
const BALLS: typeof BOXES = [
    { fill: '#3fa66b', roughness: 0.4, material: { maps: { opacity: HOLES, repeat: [8, 4] }, alphaTest: 0.5, faces: 'both' } },
    { fill: '#1b2230', roughness: 0.4, emission: '#ffffff', emissionStrength: 1.5, material: { maps: { emission: GLOW, repeat: [8, 4] } } },
    { fill: '#d96a2b', roughness: 0.5, segments: 192, material: { maps: { height: HILL, repeat: [6, 3] }, relief: { height: 0.16, level: 0.2 } } },
    { material: { maps: { ...TILES, projection: 'object', sharpness: 12 } } },
    { material: { maps: { ...TILES, normal: DOMES, projection: 'world', sharpness: 2 } } },
];

/** Every picture a lit material takes and every way to lay them, on boxes and balls; the last ball turns inside the pictures it is pinned to in the world. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 90, elevation: 8, distance: 11.5, fov: 36, target: [0, 0, 0], shadows: { quality: 'high' },
        lights: [{ type: 'sun', intensity: 0.7, orbit: 60, elevation: 45 }],
        environment: { type: 'studio', intensity: 1, background: true, blur: 0.5 },
        children: [
            el(Plane3D, { width: 16, height: 8, position: [0, 0, -2], fill: '#6d737d', roughness: 0.9 }),
            ...BOXES.map((look, i) => el(Box3D, { width: 1.2, height: 1.2, depth: 1.2, cornerRadius: i === 3 ? 0.12 : 0, position: [(i - 2.5) * 1.7, 1, 0], rotation: [18, -30, 0], ...look })),
            ...[...BALLS, BALLS[4]!].map((look, i) => el(Sphere3D, { radius: 0.72, segments: 64, position: [(i - 2.5) * 1.7, -1, 0], ...(i === 5 && { ref: turning }), ...look })),
        ],
    }));
}, [() => cmd(turning, 'to', { rotation: [0, 90, 60] }, 1.4, easeInOut('quad')), holdTail(1.4)]);

import { Canvas3D, Cylinder3D, Plane3D, Sphere3D } from '@motionscript/sdk';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

const can = (x: number, more: object) => el(Cylinder3D, { radius: 0.42, height: 1.5, segments: 96, position: [x, 0.75, 0], ...more });
const ball = (x: number, more: object) => el(Sphere3D, { radius: 0.34, segments: 64, position: [x, 0.34, 1.05], ...more });

/** Two soft boxes and nothing else, the large one moving by: their rectangles in polished, satin and brushed metal, lacquer, glass, velvet, a toon ball and a glossy floor, and their shadows. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('at', -3);
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 90, elevation: 13, distance: 9, fov: 34, target: [0, 0.75, 0],
        environment: { type: 'none' },
        lights: [
            { type: 'softBox', intensity: 1, position: ['=[at]' as never, 1.4, 2.6], target: [0, 0.6, 0], width: 1.4, height: 2.6 },
            { type: 'softBox', color: '#ffe2c0', intensity: 0.5, position: [3.4, 1.2, 1.4], target: [0, 0.6, 0], width: 0.5, height: 2.4 },
        ],
        children: [
            el(Plane3D, { width: 14, height: 9, rotation: [-90, 0, 0], fill: '#54585f', roughness: 0.22 }),
            can(-2.4, { fill: '#e6e8ea', metalness: 1, roughness: 0.05 }),
            can(-1.2, { fill: '#e6e8ea', metalness: 1, roughness: 0.3 }),
            can(0, { fill: '#c8ccd2', metalness: 1, roughness: 0.35, material: { brushed: { amount: 0.8, angle: 90 } } }),
            can(1.2, { fill: '#a01522', roughness: 0.5, material: { coat: { roughness: 0.05 } } }),
            can(2.4, { fill: '#ffffff', roughness: 0.03, material: { glass: { thickness: 0.2 } } }),
            ball(-1.8, { fill: '#d4a24a', metalness: 1, roughness: 0.15 }),
            ball(-0.6, { fill: '#1d5fd1', roughness: 0.4 }),
            ball(0.6, { fill: '#2a1030', roughness: 0.9, material: { sheen: { color: '#c8a0ff', roughness: 0.4 } } }),
            ball(1.8, { fill: '#e0793a', material: { lighting: { type: 'toon' } } }),
        ],
    }));
}, [() => variableTo('at', -1.2, 1.4, easeInOut('quad')), holdTail(1.4)]);

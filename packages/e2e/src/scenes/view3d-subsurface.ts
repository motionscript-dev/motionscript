import { Canvas3D, Cylinder3D, Plane3D, Sphere3D, Torus3D } from '@motionscript/sdk';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** A sun going round behind marble, skin, jade and a leaf, plaster beside them, and a flame in a candle that lights the ground. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('at', 250);
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 90, elevation: 12, distance: 9, fov: 34, target: [0, 0.8, 0], shadows: { quality: 'high' },
        environment: null,
        lights: [
            { type: 'sun', orbit: '=[at]' as never, elevation: 25, intensity: 1.6 },
            { type: 'sky', sky: '#bcd6f5', ground: '#8a8072', intensity: 0.12 },
            { type: 'lamp', position: [2.6, 1.05, 0.6], color: '#ffb35c', intensity: 1.2 },
        ],
        children: [
            el(Plane3D, { width: 30, height: 14, rotation: [-90, 0, 0], fill: '#54585f', roughness: 0.8 }),
            el(Sphere3D, { radius: 0.5, segments: 96, position: [-2.7, 0.5, 0.6], fill: '#e9e4da', roughness: 0.35 }),
            el(Sphere3D, { radius: 0.5, segments: 96, position: [-1.6, 0.5, 0.6], fill: '#e9e4da', roughness: 0.35, material: { subsurface: { color: '#fff0dc', radius: 0.2 } } }),
            el(Sphere3D, { radius: 0.5, segments: 96, position: [-0.5, 0.5, 0.6], fill: '#e0b196', roughness: 0.5, material: { subsurface: { color: '#ff7a55', radius: 0.12 } } }),
            el(Torus3D, { radius: 0.38, thickness: 0.14, position: [0.7, 0.52, 0.6], rotation: [0, 25, 0], fill: '#5fae83', roughness: 0.2, material: { subsurface: { color: '#b5ffc0', radius: 0.15 } } }),
            el(Plane3D, { width: 1.3, height: 1, position: [0, 1.9, -0.6], rotation: [0, 20, -12], fill: '#4f8f3a', roughness: 0.55, material: { faces: 'both', subsurface: { color: '#d8f06a', radius: 0.01 } } }),
            el(Cylinder3D, { radius: 0.4, height: 1, segments: 96, position: [2.6, 0.5, 0.6], fill: '#f3e7c9', roughness: 0.42, material: { subsurface: { color: '#ffeed2', radius: 0.3 } } }),
        ],
    }));
}, [() => variableTo('at', 200, 1.4, easeInOut('quad')), holdTail(1.4)]);

import { Box3D, Canvas3D, Plane3D, Sphere3D } from '@motionscript/sdk';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** Material layers, one object each: velvet sheen, brushed anisotropy, iridescence, procedural noise, a triplanar image, noise displacement (its shadow on the wall moving with it). */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('seed', 0);
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 90, elevation: 6, zoom: 10, fov: 40, target: [0, 0.1, 0], shadows: 'medium',
        lights: [{ type: 'sun', intensity: 2, orbit: 120, elevation: 40, shadow: true }],
        environment: { type: 'image', src: 'room.hdr', background: true, blur: 0.3 },
        children: [
            el(Plane3D, { width: 30, height: 12, position: [0, 0, -2.2], fill: '#8a8f96' }),
            el(Sphere3D, { radius: 1, position: [-2.7, 1.2, 0], fill: '#3a0a18', roughness: 0.9, material: { sheen: { color: '#ff9ab8', roughness: 0.35 } } }),
            el(Sphere3D, { radius: 1, position: [0, 1.2, 0], fill: '#c8ccd2', metalness: 1, roughness: 0.35, material: { brushed: { amount: 0.9 } } }),
            el(Sphere3D, { radius: 1, position: [2.7, 1.2, 0], fill: '#15161a', metalness: 0.2, roughness: 0.12, material: { film: { ior: 1.35, thickness: 450 } } }),
            el(Sphere3D, {
                radius: 1, position: [-2.7, -1.1, 0],
                fill: { noise: 'fbm', scale: 3, seed: '=[seed]' as never, colors: ['#1d3b2a', '#c9b37a'] },
                material: { maps: { roughness: { noise: 'ridged', scale: 5 }, normal: { noise: 'cells', scale: 4 } } },
            }),
            el(Box3D, {
                width: 1.5, height: 1.5, depth: 1.5, cornerRadius: 0.2, position: [0, -1.1, 0], rotation: [25, 35, 0], roughness: 0.5,
                material: { maps: { color: { src: 'kingfisher.jpg', wrapS: 'mirror', wrapT: 'mirror' }, projection: 'object', size: 1 / 0.6 } },
            }),
            el(Sphere3D, {
                radius: 0.9, segments: 160, position: [2.7, -1.1, 0], fill: '#d96a2b', roughness: 0.45,
                material: { maps: { height: { noise: 'ridged', scale: 2.5, octaves: 5, seed: '=[seed]' as never } }, relief: { height: 0.25, level: 0 } },
            }),
        ],
    }));
}, [() => variableTo('seed', 0.6, 1.4, easeInOut('quad')), holdTail(1.4)]);

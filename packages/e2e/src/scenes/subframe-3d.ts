import { Box3D, Canvas3D, Plane3D, Sphere3D } from '@motionscript/sdk';
import { createRef, el, linear, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/**
 * A box spinning fast under a camera orbiting the other way, a ball crossing the
 * frame and a soft sun shadow, with `motionBlur: 180` on the viewport and 16
 * samples a frame: each blurs by its own motion relative to the camera,
 * occluded correctly, and spreads the shadow's penumbra across the light's disk.
 */
const view = createRef<Canvas3D>();
export default scene((stage) => {
    stage.set({ fill: 'bg', samples: 16 });
    stage.variable('spin', 0);
    stage.variable('roll', -5);
    stage.add(
        el(Canvas3D, {
            ref: view, width: 960, height: 540, orbit: 20, elevation: 22, distance: 9, fov: 40, target: [0, 0.6, 0],
            shadows: { quality: 'high' }, motionBlur: 180,
            lights: [
                { type: 'sky', intensity: 0.22, sky: '#dfe8ee', ground: '#3c7a8a' },
                { type: 'sun', intensity: 0.76, orbit: 130, elevation: 50, size: 7 },
            ],
            children: [
                el(Plane3D, { width: 14, height: 14, rotation: [-90, 0, 0], fill: '#c9ced8', roughness: 0.9 }),
                el(Box3D, {
                    width: 1.8, height: 1.8, depth: 1.8, y: 1.2, fill: '#e0533d', roughness: 0.4,
                    rotation: [0, '=[spin]', 0] as never,
                }),
                el(Sphere3D, { radius: 0.5, x: '=[roll]' as never, y: 0.5, z: 2, fill: '#3d6fe0', roughness: 0.3 }),
            ],
        }),
    );
}, [
    [
        () => variableTo('spin', 1080, 1.8, linear()),
        () => variableTo('roll', 5, 1.8, linear()),
        () => view().orbitTo({ data: { orbit: 100 }, duration: 1.8, easing: linear() }),
    ],
    holdTail(1.8),
]);

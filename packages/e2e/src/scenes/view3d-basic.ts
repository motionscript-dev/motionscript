import { Canvas3D, Box3D } from '@motionscript/sdk';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/**
 * The baseline 3D render: a lit box rotating inside a `Canvas3D`.
 *
 * Covers the whole 3D path in one frame — the `Node3D` tree recording into a
 * `Scene3D`, the reconciler building a three scene from it, the platform renderer
 * rasterizing that, and the result being uploaded and shaded through the shape's
 * own fill. Deliberately plain (one box, one light, a fixed camera) so a diff here
 * means the *pipeline* changed, not the scene.
 *
 * Rotation follows a variable a tween drives rather than a clock read, so the
 * frame at a given index is identical whether it was played or seeked to — which
 * is what makes it comparable at all.
 */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('spin', 0);

    stage.add(
        el(Canvas3D, {
            width: 480, height: 320, cornerRadius: 16,
            orbit: 90, elevation: 17.7447, distance: 5.2498, fov: 45,
            lights: [{ type: 'ambient', intensity: 0.11 }, { type: 'sun', intensity: 0.7, orbit: 53.1301, elevation: 45 }],
            children: [
                el(Box3D, {
                    width: 2,
                    height: 2,
                    depth: 2,
                    fill: '#e0533d',
                    roughness: 0.4,
                    metalness: 0.1,
                    rotation: [0, '=[spin]', 0] as never,
                }),
            ],
        }),
    );
}, [
    () => variableTo('spin', 180, 1.4, easeInOut('quad')),
    holdTail(1.4),
]);

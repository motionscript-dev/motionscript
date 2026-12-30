import { Canvas3D, Post } from '@motionscript/sdk';
import { RealOrganic } from '@/components/realism-organic';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** A candle, a thin leaf lit from behind, a stone and fruit. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('orbit', 95);
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: '=[orbit]', elevation: 14, distance: 9, fov: 33, target: [-0.3, 0.95, 0],
        shadows: { quality: 'high' },
        indirect: true,
        post: [Post.bloom({ threshold: 1.2, strength: 0.6, radius: 0.5 })],
        lights: [
            { type: 'lamp', color: '#ffb35c', intensity: 7, position: [-0.56, 2.15, -0.2], size: 0.2 },
            { type: 'spot', color: '#fff3dc', intensity: 3.5, position: [3.4, 4.2, -3.2], target: [1.7, 1.5, -0.5], angle: 34, penumbra: 1, size: 0.3 },
            { type: 'softBox', color: '#c9d8ff', intensity: 1.2, position: [-4, 3.4, 4], target: [0, 0.6, 0], width: 3, height: 2 },
        ],
        children: [el(RealOrganic, {})],
    }));
}, [() => variableTo('orbit', 85, 1.4, easeInOut('quad')), holdTail(1.4)]);

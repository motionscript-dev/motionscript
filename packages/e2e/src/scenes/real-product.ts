import { Canvas3D, Post } from '@motionscript/sdk';
import { RealProduct } from '@/components/realism-product';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** Polished and brushed metal, glass and glossy plastic on a table, lit by soft boxes. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('orbit', 96);
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: '=[orbit]', elevation: 17, zoom: 13, fov: 33, target: [0.3, 0.9, 0],
        shadows: 'high', tone: 'aces',
        post: [Post.ssao({ radius: 0.35, intensity: 1 })],
        lights: [
            { type: 'softBox', intensity: 5, position: [-5, 5, 4], target: [0, 0.5, 0], width: 4, height: 3 },
            { type: 'softBox', intensity: 6, position: [6, 2.5, 1], target: [0, 1, 0], width: 1, height: 4 },
            { type: 'softBox', intensity: 5, position: [1, 4.5, -4.8], target: [0, 0.8, 0], width: 6, height: 1.5 },
        ],
        children: [el(RealProduct, {})],
    }));
}, [() => variableTo('orbit', 84, 1.4, easeInOut('quad')), holdTail(1.4)]);

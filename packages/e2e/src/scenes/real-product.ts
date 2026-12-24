import { Canvas3D, Post } from '@motionscript/sdk';
import { RealProduct } from '@/components/realism-product';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** Polished and brushed metal, glass and glossy plastic on a table, in the product studio. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('orbit', 96);
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: '=[orbit]', elevation: 17, distance: 13, fov: 33, target: [0.3, 0.9, 0],
        shadows: 'high',
        post: [Post.ssao({ radius: 0.35, intensity: 1 })],
        children: [el(RealProduct, {})],
    }));
}, [() => variableTo('orbit', 84, 1.4, easeInOut('quad')), holdTail(1.4)]);

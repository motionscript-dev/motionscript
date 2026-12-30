import { Canvas3D } from '@motionscript/sdk';
import { RealProduct } from '@/components/realism-product';
import { el, scene } from '../doc';
import { holdTail } from './_lib';

/** `real-product` with worn edges on three of its things, for `bench-3d.ts`. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 90, elevation: 17, distance: 13, fov: 33, target: [0.3, 0.9, 0],
        shadows: { quality: 'high' },
        indirect: true,
        children: [el(RealProduct, { worn: true })],
    }));
}, [holdTail(1.4)]);

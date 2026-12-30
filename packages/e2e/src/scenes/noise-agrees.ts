import { Canvas3D } from '@motionscript/sdk';
import { NoiseAgrees } from '@/components/programmable3d';
import { el, scene } from '../doc';
import { holdTail } from './_lib';

/** Noise in code against noise in a shader, near the center (top) and up to 20,000 units out (bottom). Any red is a point where they differ. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(
        el(Canvas3D, { width: 960, height: 540, orbit: 90, elevation: 0, distance: 12.4, fov: 40, children: [el(NoiseAgrees, {})] }),
    );
}, [holdTail(0)]);

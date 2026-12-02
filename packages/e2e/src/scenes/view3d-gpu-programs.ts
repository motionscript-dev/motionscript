import { Canvas3D } from '@motionscript/sdk';
import { GpuPieces } from '@/components/programmable3d';
import { el, scene } from '../doc';
import { holdTail } from './_lib';

/** GPU programs: a generated texture, a mesh a kernel fills, and sorted particles. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(
        el(Canvas3D, {
            width: 960, height: 540, orbit: 90, elevation: 18, zoom: 7, fov: 40, shadows: true,
            lights: [{ type: 'sky', intensity: 0.7, sky: '#dfe8ee', ground: '#3c7a8a' }, { type: 'sun', intensity: 2.4, orbit: 120, elevation: 45, shadow: true }],
            children: [el(GpuPieces, {})],
        }),
    );
}, [holdTail(0)]);

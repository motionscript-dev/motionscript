import { Canvas3D } from '@motionscript/sdk';
import { OceanWater } from '@/components/programmable3d';
import { el, scene } from '../doc';
import { holdTail } from './_lib';

/** An ocean component: waves, a sky shader, refraction by depth and a planar mirror. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(
        el(Canvas3D, {
            width: 960, height: 540, orbit: 90, elevation: 9, zoom: 14, fov: 45, target: [0, 1, 0], tone: 'aces', shadows: true,
            lights: [{ type: 'sky', intensity: 0.6, sky: '#dfe8ee', ground: '#3c7a8a' }, { type: 'sun', intensity: 2.6, color: '#ffe6c0', orbit: -58, elevation: 20, shadow: true }],
            children: [el(OceanWater, {})],
        }),
    );
}, [holdTail(0)]);

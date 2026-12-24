import { Canvas3D } from '@motionscript/sdk';
import { SolidBuilding } from '@/components/solids';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** A recipe that is another one every few frames: each is drawn as it is asked for, also by a seek. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('turn', 0);
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: '=55 + [turn] * 180', elevation: 12, zoom: 42, fov: 35, target: [0, 9.2, 0],
        shadows: 'high', environment: { type: 'studio' },
        lights: [{ type: 'sun', intensity: 2.6, orbit: '=20 + [turn] * 180' as never, elevation: 42, shadow: { softness: 1 } }],
        children: [el(SolidBuilding, { floors: '=2 + [turn] * 4' as never })],
    }));
}, [() => variableTo('turn', 1, 1.4, easeInOut('quad')), holdTail(1.4)]);

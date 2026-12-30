import { Canvas3D } from '@motionscript/sdk';
import { SolidBottle, SolidChair, SolidGear, SolidNamePlate, SolidPhone } from '@/components/solids';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** Cuts, bevels, bends, letters and named parts, each thing turning half round on its spot. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('turn', -30);
    const turn = (tilt = 0) => [tilt, '=[turn]', 0] as never;
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 90, elevation: 14, distance: 11, fov: 35, target: [0, 1.3, 0],
        shadows: { quality: 'high' }, environment: { type: 'studio', intensity: 1 },
        lights: [{ type: 'sun', intensity: 0.64, orbit: 60, elevation: 45 }],
        children: [
            el(SolidBottle, { position: [-4.2, 0, 0], rotation: turn() }),
            el(SolidChair, { position: [-2.2, 0, 0], rotation: turn(), scale: 1.2 }),
            el(SolidPhone, { position: [0.3, 1.6, 0], rotation: turn() }),
            el(SolidGear, { position: [2.7, 2.2, 0], rotation: turn() }),
            el(SolidNamePlate, { position: [3.2, 0.5, 0.4], rotation: turn(), scale: 0.9 }),
        ],
    }));
}, [() => variableTo('turn', 150, 1.4, easeInOut('quad')), holdTail(1.4)]);

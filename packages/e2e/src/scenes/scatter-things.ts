import { Canvas3D } from '@motionscript/sdk';
import { ScatteredBooks, ScatteredRivets, ScatteredRock } from '@/components/scattered';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** A rock with grass where it is flat, rivets along a tank's seams, and books side by side. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('grow', 0.4);
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 90, elevation: 14, distance: 5.6, fov: 34, target: [0, 0.65, 0],
        shadows: { quality: 'high' }, environment: { type: 'studio', layout: 'portrait', intensity: 1 },
        lights: [{ type: 'sun', intensity: 0.64, orbit: 50, elevation: 45 }],
        children: [
            el(ScatteredRock, { position: [-1.9, 0, 0.2], scale: 1.5, grow: '=[grow]' as never }),
            el(ScatteredRivets, { position: [0.1, 0.8, -0.2], grow: '=[grow]' as never }),
            el(ScatteredBooks, { position: [1.9, 0, 0], rotation: [0, -12, 0] as never }),
        ],
    }));
}, [() => variableTo('grow', 1, 1, easeInOut('quad')), holdTail(1)]);

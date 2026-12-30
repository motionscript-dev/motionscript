import { Canvas3D } from '@motionscript/sdk';
import { RealOutdoor } from '@/components/realism-outdoor';
import { ScatteredLawn } from '@/components/scattered';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** The house of `real-outdoor` with 20,000 tufts of grass, 500 pebbles and leaves around it. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('orbit', 62);
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: '=[orbit]', elevation: 21, distance: 43, fov: 36, target: [0, 2.6, 1],
        shadows: { quality: 'high' }, fill: '#a9c8ea',
        indirect: true,
        lights: [
            { type: 'sky', sky: '#cfe2ff', ground: '#77704f', intensity: 0.29 },
            { type: 'sun', color: '#fff1da', intensity: 0.95, orbit: 42, elevation: 38 },
        ],
        children: [el(RealOutdoor, {}), el(ScatteredLawn, { tall: 0.3, wide: 0.02 })],
    }));
}, [() => variableTo('orbit', 72, 1.4, easeInOut('quad')), holdTail(1.4)]);

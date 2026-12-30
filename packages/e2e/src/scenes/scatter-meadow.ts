import { Canvas3D } from '@motionscript/sdk';
import { RealOutdoor } from '@/components/realism-outdoor';
import { ScatteredLawn } from '@/components/scattered';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** The same lawn as someone standing on it sees it, dense where they stand; it grows in, and the wind goes over it. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('grow', 0.35);
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 64.6, elevation: 1.2, distance: 15, target: [2.6, 1.2, 4], fov: 45,
        shadows: { quality: 'high' }, fill: '#a9c8ea',
        indirect: true,
        lights: [
            { type: 'sky', sky: '#cfe2ff', ground: '#77704f', intensity: 0.29 },
            { type: 'sun', color: '#fff1da', intensity: 0.95, orbit: 42, elevation: 38 },
        ],
        children: [el(RealOutdoor, {}), el(ScatteredLawn, { blades: 60_000, tall: 0.09, wide: 0.004, tuft: 16, near: [6, 13, 9], pebbles: 400, leaves: 500, grow: '=[grow]' as never })],
    }));
}, [() => variableTo('grow', 1, 1, easeInOut('quad')), holdTail(1)]);

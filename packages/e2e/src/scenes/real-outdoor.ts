import { Canvas3D } from '@motionscript/sdk';
import { RealOutdoor } from '@/components/realism-outdoor';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** A building and ground about 60 units wide under one sun, with small objects around it. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('orbit', 62);
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: '=[orbit]', elevation: 21, zoom: 43, fov: 36, target: [0, 2.6, 1],
        shadows: 'high', tone: 'aces', fill: '#a9c8ea',
        lights: [
            { type: 'sky', sky: '#cfe2ff', ground: '#77704f', intensity: 0.9 },
            { type: 'sun', color: '#fff1da', intensity: 3, orbit: 42, elevation: 38, shadow: true },
        ],
        children: [el(RealOutdoor, {})],
    }));
}, [() => variableTo('orbit', 72, 1.4, easeInOut('quad')), holdTail(1.4)]);

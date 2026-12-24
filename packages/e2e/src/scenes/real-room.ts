import { Canvas3D, Post } from '@motionscript/sdk';
import { RealRoom } from '@/components/realism-room';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** A room with a red wall, a table and a chair on thin legs, and sun through a window. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('orbit', 87);
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: '=[orbit]', elevation: 11, zoom: 7.4, fov: 52, target: [0, 1.15, -0.9],
        shadows: 'high', tone: 'aces', fill: '#b9d3ee',
        post: [Post.ssao({ radius: 0.4, intensity: 1 })],
        lights: [
            { type: 'ambient', intensity: 0.3 },
            { type: 'sun', color: '#fff0d8', intensity: 4, orbit: 4, elevation: 31, shadow: true },
            { type: 'softBox', color: '#dbe8ff', intensity: 2.5, position: [3.9, 1.8, -0.3], target: [0, 1.3, -0.3], width: 2.2, height: 1.6 },
        ],
        children: [el(RealRoom, {})],
    }));
}, [() => variableTo('orbit', 95, 1.4, easeInOut('quad')), holdTail(1.4)]);

import { Canvas3D } from '@motionscript/sdk';
import { WornThings } from '@/components/worn';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** Paint that chips along the edges, dirt in the creases and dust on top, before a wall whose bricks don't repeat. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('age', 0.2);
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 90, elevation: 14, distance: 8.2, fov: 32, target: [0, 0.8, 0], shadows: { quality: 'high' },
        environment: { type: 'studio', intensity: 0.8 },
        lights: [{ type: 'sun', orbit: 45, elevation: 48, intensity: 1.2 }],
        children: [el(WornThings, { age: '=[age]' as never })],
    }));
}, [() => variableTo('age', 1, 1.4, easeInOut('quad')), holdTail(1.4)]);

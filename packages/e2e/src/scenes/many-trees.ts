import { Canvas3D } from '@motionscript/sdk';
import { ManyTrees } from '@/components/many-trees';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** 2,400 trees seen from among them: what a frame costs when most of the scene is out of view or behind something. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('orbit', 30);
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: '=[orbit]', elevation: 9, distance: 24, fov: 42, target: [0, 2, 0],
        shadows: { quality: 'high' }, fill: '#c3d4e2', indirect: true,
        lights: [
            { type: 'sky', sky: '#d5e4f5', ground: '#6b6a55', intensity: 0.35 },
            { type: 'sun', color: '#fff0d8', intensity: 0.95, orbit: 60, elevation: 32 },
        ],
        children: [el(ManyTrees, {})],
    }));
}, [() => variableTo('orbit', 42, 1.4, easeInOut('quad')), holdTail(1.4)]);

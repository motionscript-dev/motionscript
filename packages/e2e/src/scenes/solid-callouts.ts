import { Callout3D, Canvas3D } from '@motionscript/sdk';
import { SolidFlask, SolidPhone } from '@/components/solids';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** Callouts on named parts, dim while their part is turned away, and a flask cut open with its cut faces filled. */
export default scene((stage) => {
    stage.set({ fill: '#eef0f2' });
    stage.variable('turn', -30);
    stage.variable('cut', 1);
    const ink = { fill: '#15181c', fontFamily: 'Inter' };
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 90, elevation: 16, zoom: 9, fov: 35, target: [0, 0.1, 0], fill: [],
        shadows: 'medium', environment: { type: 'studio' },
        lights: [{ type: 'sun', intensity: 2, orbit: 60, elevation: 45, shadow: { softness: 2 } }],
        children: [
            el(SolidPhone, {
                position: [-2, 0, 0], rotation: [0, '=[turn]', 0] as never,
                children: [
                    el(Callout3D, { ...ink, text: 'Screen', part: 'screen', at: [-0.4, 0.5, 1], offset: { x: -150, y: 90 } }),
                    el(Callout3D, { ...ink, text: 'Two lenses', part: 'lens', at: [0, 0, -1], offset: { x: 140, y: 120 } }),
                ],
            }),
            el(SolidFlask, {
                position: [2, -0.2, 0], rotation: [0, -40, 0], cut: '=[cut]' as never,
                children: [
                    el(Callout3D, { ...ink, text: 'Vacuum\nbetween two walls', at: [0, -0.2, 0.83], offset: { x: 170, y: -40 } }),
                    el(Callout3D, { ...ink, text: 'Cap', part: 'cap', at: [0, 1, 0], offset: { x: 90, y: 60 }, behind: 0 }),
                ],
            }),
        ],
    }));
}, [() => variableTo('turn', 150, 1.4, easeInOut('quad')), () => variableTo('cut', 0, 1.4, easeInOut('quad')), holdTail(1.4)]);

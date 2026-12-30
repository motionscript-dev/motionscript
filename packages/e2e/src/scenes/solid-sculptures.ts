import { Canvas3D } from '@motionscript/sdk';
import { SculptedBoulder, SculptedCat } from '@/components/sculptures';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** What grows and what wears: a bronze cat that breathes in as it turns, beside a rock. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('turn', -30);
    stage.variable('breath', 0);
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 90, elevation: 12, distance: 5.4, fov: 30, target: [0.35, 0.85, 0],
        shadows: { quality: 'high' }, environment: { type: 'studio', layout: 'portrait', intensity: 1 },
        lights: [{ type: 'sun', intensity: 0.64, orbit: 50, elevation: 45 }],
        children: [
            el(SculptedCat, { position: [-0.5, 0, 0], rotation: [0, '=[turn]', 0] as never, scale: 1.8, breath: '=[breath]' as never }),
            el(SculptedBoulder, { position: [1.3, 0, 0], rotation: [0, '=[turn]', 0] as never, scale: 1.6 }),
        ],
    }));
}, [[() => variableTo('turn', 130, 1.4, easeInOut('quad')), () => variableTo('breath', 1, 1.4, easeInOut('quad'))], holdTail(1.4)]);

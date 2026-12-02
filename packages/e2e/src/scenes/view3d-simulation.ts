import { Canvas3D, Post } from '@motionscript/sdk';
import { DriftingPuff } from '@/components/programmable3d';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** A simulation with an animated wind, drawn as a lit volume in volumetric fog, with bloom. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('wind', 1);
    stage.add(
        el(Canvas3D, {
            width: 960, height: 540, orbit: 80, elevation: 12, zoom: 7, fov: 40, tone: 'aces', shadows: true, post: [Post.bloom({ threshold: 1, strength: 0.4 })],
            lights: [{ type: 'sky', intensity: 0.5, sky: '#dfe8ee', ground: '#3c4a5a' }, { type: 'sun', intensity: 2.4, orbit: 120, elevation: 40, shadow: true }],
            children: [el(DriftingPuff, { wind: '=[wind]' as never })],
        }),
    );
}, [() => variableTo('wind', -1, 1.4, easeInOut('quad')), holdTail(1.4)]);

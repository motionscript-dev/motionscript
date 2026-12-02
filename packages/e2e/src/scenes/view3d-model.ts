import { Canvas3D } from '@motionscript/sdk';
import { ModelKit } from '@/components/models3d';
import { el, linear, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** A glTF model: materials and textures, skinning and morphs posed at a time, copies, replaced materials, its geometry reused. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('time', 0);
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 85, elevation: 12, zoom: 9, fov: 40, target: [0.6, 1.2, 0], shadows: true,
        lights: [{ type: 'sky', intensity: 0.8, sky: '#dfe8ee', ground: '#3c7a8a' }, { type: 'sun', intensity: 2.6, orbit: 100, elevation: 35, shadow: true }],
        children: [el(ModelKit, { time: '=[time]' as never })],
    }));
}, [() => variableTo('time', 1.4, 1.4, linear()), holdTail(1.4)]);

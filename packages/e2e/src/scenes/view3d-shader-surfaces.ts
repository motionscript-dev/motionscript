import { Canvas3D } from '@motionscript/sdk';
import { ShaderSurfaces } from '@/components/programmable3d';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** 3D user shaders: a lit surface, a displaced one that casts its own shadow, and one with its own light. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('amount', 0);
    stage.add(
        el(Canvas3D, {
            width: 960, height: 540, orbit: 90, elevation: 16, zoom: 7, fov: 40, shadows: true,
            lights: [{ type: 'sky', intensity: 0.7, sky: '#dfe8ee', ground: '#3c7a8a' }, { type: 'sun', intensity: 2.4, orbit: 120, elevation: 45, shadow: true }],
            children: [el(ShaderSurfaces, { amount: '=[amount]' as never })],
        }),
    );
}, [() => variableTo('amount', 1, 1.4, easeInOut('quad')), holdTail(1.4)]);

import { Canvas3D } from '@motionscript/sdk';
import { PanoramaBalls } from '@/components/models3d';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';

/** An HDR panorama: reflected at every roughness, lighting what is matt, blurred behind, turned. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('turn', 0);
    stage.add(el(Canvas3D, { width: 960, height: 540, orbit: 90, elevation: 4, distance: 9, fov: 40, lights: [], children: [el(PanoramaBalls, { turn: '=[turn]' as never })] }));
}, [() => variableTo('turn', 120, 1.4, easeInOut('quad')), holdTail(1.4)]);

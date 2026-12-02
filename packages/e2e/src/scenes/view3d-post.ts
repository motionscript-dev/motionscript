import { Canvas3D } from '@motionscript/sdk';
import { Blocks, BLOCKS_POST } from '@/components/models3d';
import { el, scene } from '../doc';

/** Ambient occlusion, depth of field and outlines over one scene. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 80, elevation: 16, zoom: 10, fov: 40, target: [0, 0.6, 0], shadows: true, post: BLOCKS_POST,
        lights: [{ type: 'sky', intensity: 0.8, sky: '#dfe8ee', ground: '#3c7a8a' }, { type: 'sun', intensity: 2.6, orbit: 100, elevation: 35, shadow: true }],
        children: [el(Blocks, {})],
    }));
});

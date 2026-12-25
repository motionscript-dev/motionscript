import { Canvas3D } from '@motionscript/sdk';
import { Blocks, BLOCKS_POST } from '@/components/models3d';
import { el, scene } from '../doc';

/** Ambient occlusion, depth of field and outlines over one scene. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(el(Canvas3D, {
        width: 960, height: 540, orbit: 80, elevation: 16, distance: 10, fov: 40, target: [0, 0.6, 0], fStop: 0.12, focus: 9, indirect: { reach: 0.6, strength: 1.2 }, post: BLOCKS_POST,
        lights: [{ type: 'sky', intensity: 0.25, sky: '#dfe8ee', ground: '#3c7a8a' }, { type: 'sun', intensity: 0.83, orbit: 100, elevation: 35 }],
        children: [el(Blocks, {})],
    }));
});

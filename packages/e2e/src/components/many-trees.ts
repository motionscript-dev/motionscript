import { component3d, Graphics3D, Mat, Solid, type Transform3D } from '@motionscript/sdk';
import { random } from './realism-parts';

const COUNT = 2400;

/** Firs of five cones and a trunk on level ground, all round the camera and close enough together that most of each is hidden. */
export const ManyTrees = component3d({
    key: 'manyTrees',
    render: (ctx) => {
        const next = random(7);
        const stand: Transform3D[] = Array.from({ length: COUNT }, () => {
            const size = 0.7 + next() * 0.6;
            return { position: [(next() - 0.5) * 90, 0, (next() - 0.5) * 90], rotation: [0, next() * 360, 0], scale: [size, size * (0.9 + next() * 0.3), size] };
        });
        const crown = Solid.union(...[0, 1, 2, 3, 4].map((i) => Solid.cone({ radius: 1.1 - i * 0.2, height: 1.5, segments: 48 }).move([0, 1.4 + i * 0.75, 0])));
        const g3 = new Graphics3D();
        g3.plane({ width: 120, height: 120, rotation: [-90, 0, 0], fill: '#6f7d58', roughness: 1 });
        g3.instances(Solid.cylinder({ radius: 0.14, height: 1.4 }).move([0, 0.7, 0]), { instances: stand, material: Mat.lit({ fill: '#5b4330', roughness: 0.9 }) });
        g3.instances(crown, { instances: stand, material: Mat.lit({ fill: { noise: 'fbm', scale: 3, colors: ['#2f4a2c', '#4d6b3c'] }, roughness: 0.85 }) });
        ctx.draw(g3);
    },
});

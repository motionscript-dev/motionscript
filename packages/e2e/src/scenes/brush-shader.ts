import { Brushes, Fills } from '@motionscript/sdk';
import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, RED, row, sheet, stroked } from './_strokes';

const DRY = `
struct Params { hairs: f32, dry: f32 }

fn brush(in: BrushIn) -> vec4f {
    let hair = floor((in.across * 0.5 + 0.5) * u.hairs);
    let load = 0.4 + 0.6 * hash(vec2f(hair, in.seed));
    return in.paint * (1.0 - smoothstep(load - 0.1, load, in.along * u.dry));
}`;

/** A brush written in WGSL, with uniforms, over solid, gradient and image fills. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(row(0.2, 0.12), { weight: 90, fill: RED, brush: Brushes.shader(DRY, { uniforms: { hairs: 40, dry: 1 }, seed: 4 }) }),
        stroked(row(0.5, 0.12), { weight: 90, fill: Fills.linearGradient(['#2a4fa8', '#c8452f']), brush: Brushes.shader(DRY, { uniforms: { hairs: 24, dry: 0.8 }, seed: 9 }) }),
        stroked(row(0.8, 0.12), { weight: 90, fill: Fills.image('kingfisher.jpg', { fit: 'fill' }), brush: Brushes.shader(DRY, { uniforms: { hairs: 60, dry: 0.9 }, seed: 2 }) }),
    ]));
}, [holdTail(0)]);

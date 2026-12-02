import { Brushes } from '@motionscript/sdk';
import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, INK, RED, curve, sheet, stroked } from './_strokes';

const LOOPS = curve(Array.from({ length: 80 }, (_, i): [number, number] => {
    const t = (i / 79) * Math.PI * 8;
    return [0.09 + (i / 79) * 0.8 + 0.055 * Math.sin(t), 0.42 + 0.26 * Math.cos(t)];
}));

/** A calligraphy nib held at an angle. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(LOOPS, { weight: 62, fill: INK, brush: Brushes.nib({ angle: 40, ratio: 0.14 }) }),
        stroked(curve([[0.08, 0.88], [0.4, 0.84], [0.7, 0.9], [0.92, 0.84]]), { weight: 26, fill: RED, profile: 'taper', brush: Brushes.nib({ angle: 20, ratio: 0.3 }) }),
    ]));
}, [holdTail(0)]);

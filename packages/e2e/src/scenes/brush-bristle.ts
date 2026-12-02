import { Brushes } from '@motionscript/sdk';
import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, RED, BLUE, OCHRE, curve, row, sheet, stroked } from './_strokes';

/** A dry brush whose hairs run out of paint. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(row(0.3, 0.1), { weight: 110, fill: RED, brush: Brushes.bristle({ count: 60, load: 0.75, variation: 0.4, seed: 4 }) }),
        stroked(row(0.7, 0.1), { weight: 110, fill: BLUE, brush: Brushes.bristle({ count: 50, load: 0.6, variation: 0.3, seed: 60 }) }),
        stroked(curve([[0.62, 0.08], [0.7, 0.5], [0.74, 0.94]]), { weight: 80, fill: OCHRE, profile: [1, 0.8, 0.5], brush: Brushes.bristle({ seed: 90 }) }),
    ]));
}, [holdTail(0)]);

import { Brushes } from '@motionscript/sdk';
import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, BLUE, OCHRE, RED, curve, ring, sheet, stroked } from './_strokes';

const AIR = Brushes.stamp({ tip: 'soft', spacing: 0.08, flow: 0.12 });

/** A soft tip laid down faintly, building up where it passes again. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(ring(0.26, 0.5, 0.12), { weight: 150, fill: OCHRE, brush: AIR }),
        stroked(curve([[0.48, 0.72], [0.64, 0.6], [0.8, 0.7], [0.95, 0.62]]), { weight: 130, fill: BLUE, brush: AIR }),
        stroked(curve([[0.5, 0.36], [0.7, 0.26], [0.92, 0.34]]), { weight: 80, fill: RED, profile: 'taper', brush: AIR }),
    ]));
}, [holdTail(0)]);

import { Brushes } from '@motionscript/sdk';
import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, INK, curve, ring, sheet, stroked } from './_strokes';

const BOIL = Brushes.rough({ amplitude: 5, wavelength: 50, passes: 2, seed: 4, boil: 6 });

/** A boiling line: the seed steps on several times a second. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(ring(0.5, 0.5, 0.36), { weight: 7, fill: INK, brush: BOIL }),
        stroked(ring(0.44, 0.4, 0.03), { weight: 7, fill: INK, brush: BOIL }),
        stroked(ring(0.56, 0.4, 0.03), { weight: 7, fill: INK, brush: BOIL }),
        stroked(curve([[0.4, 0.58], [0.45, 0.68], [0.55, 0.68], [0.6, 0.58]]), { weight: 7, fill: INK, cap: 'round', brush: BOIL }),
    ]));
}, [holdTail(0)]);

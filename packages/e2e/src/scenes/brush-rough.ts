import { Brushes } from '@motionscript/sdk';
import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, INK, BLUE, RED, lines, ring, sheet, stroked } from './_strokes';

/** A sketched line over perfect shapes, in several passes. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(lines([[0.07, 0.25], [0.33, 0.25], [0.33, 0.75], [0.07, 0.75]], true), { weight: 5, fill: INK, brush: Brushes.rough({ amplitude: 5, wavelength: 46, passes: 2, seed: 3 }) }),
        stroked(ring(0.52, 0.5, 0.26), { weight: 5, fill: RED, brush: Brushes.rough({ amplitude: 5, wavelength: 60, passes: 2, seed: 8 }) }),
        stroked(lines([[0.73, 0.75], [0.83, 0.22], [0.94, 0.75]], true), { weight: 5, fill: BLUE, brush: Brushes.rough({ amplitude: 4, wavelength: 40, passes: 3, seed: 9 }) }),
    ]));
}, [holdTail(0)]);

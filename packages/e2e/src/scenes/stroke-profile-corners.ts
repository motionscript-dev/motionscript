import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, INK, BLUE, RED, lines, ring, row, sheet, stroked } from './_strokes';

/** A profile round corners, along dashes, on closed contours, and with end markers. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(lines([[0.06, 0.4], [0.16, 0.1], [0.26, 0.4], [0.36, 0.1]]), { weight: 40, fill: INK, join: 'miter', miterLimit: 10, profile: [0.4, 1] }),
        stroked(lines([[0.44, 0.4], [0.54, 0.1], [0.64, 0.4], [0.74, 0.1]]), { weight: 40, fill: BLUE, join: 'round', cap: 'round', profile: [1, 0.4] }),
        stroked(ring(0.88, 0.25, 0.16), { weight: 30, fill: RED, profile: [0.2, 1, 0.2] }),
        stroked(row(0.64), { weight: 26, fill: INK, dash: [46, 26], cap: 'round', profile: 'leaf' }),
        stroked(row(0.86), { weight: 14, fill: BLUE, endCap: 'triangle', capScale: 4, profile: [0.1, 1] }),
    ]));
}, [holdTail(0)]);

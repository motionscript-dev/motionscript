import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, INK, BLUE, RED, row, sheet, stroked } from './_strokes';

/** Width along a path: presets, lists of widths, and stops with a reach to each side. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(row(0.12), { weight: 34, fill: INK, profile: 'taper' }),
        stroked(row(0.3), { weight: 34, fill: INK, profile: 'taperOut', cap: 'round' }),
        stroked(row(0.48), { weight: 34, fill: BLUE, profile: 'leaf' }),
        stroked(row(0.66), { weight: 34, fill: INK, profile: [0.1, 1, 0.3, 0.9, 0.2], cap: 'round' }),
        stroked(row(0.86), { weight: 34, fill: RED, profile: [{ at: 0, width: [0, 0.2] }, { at: 0.5, width: [1, 0.1] }, { at: 1, width: [0, 0.2] }] }),
    ]));
}, [holdTail(0)]);

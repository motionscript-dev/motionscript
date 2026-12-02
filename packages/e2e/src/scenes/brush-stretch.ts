import { Brushes } from '@motionscript/sdk';
import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, BLUE, PLUM, GREEN, curve, row, sheet, stroked } from './_strokes';

const SWIPE = 'M 0 20 C 20 4 50 6 70 10 L 100 2 L 78 18 L 98 20 L 74 28 L 96 34 L 70 38 L 88 46 C 60 48 30 52 4 42 L 14 36 L 0 30 L 10 26 Z';
const LEAF_ART = 'M 0 10 Q 50 -10 100 10 Q 50 30 0 10 Z';
const VEIN = 'M 4 9 L 92 9.6 L 92 10.4 L 4 11 Z';

/** Vector artwork stretched along a path. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(row(0.2, 0.14), { weight: 90, fill: PLUM, brush: Brushes.stretch({ shape: SWIPE }) }),
        stroked(row(0.5, 0.14), { weight: 90, fill: BLUE, brush: Brushes.stretch({ shape: SWIPE, reverse: true }) }),
        stroked(curve([[0.1, 0.9], [0.4, 0.68], [0.7, 0.95], [0.92, 0.72]]), { weight: 60, fill: GREEN, profile: 'leaf', brush: Brushes.stretch({ shape: [{ data: LEAF_ART }, { data: VEIN, fill: 'white/60' }] }) }),
    ]));
}, [holdTail(0)]);

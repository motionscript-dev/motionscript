import { Brushes } from '@motionscript/sdk';
import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, RED, curve, row, sheet, stroked } from './_strokes';

const STRAND = 'M 2 34 C 2 20 18 2 34 2 C 44 2 46 8 46 12 C 46 26 30 44 14 44 C 4 44 2 38 2 34 Z';
const ROPE = [
    { data: STRAND, fill: '#6e4b20' },
    { data: 'M 5 34 C 5 22 20 5 34 5 C 42 5 43 9 43 12 C 43 25 28 41 14 41 C 6 41 5 37 5 34 Z' },
    { data: 'M 12 30 C 14 22 24 12 34 11 C 26 16 18 24 16 32 Z', fill: 'white/45' },
];

/** A rope tile bent along a path, its copies overlapping. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(curve([[0.06, 0.6], [0.2, 0.3], [0.36, 0.14], [0.54, 0.24], [0.56, 0.5], [0.44, 0.56], [0.42, 0.36], [0.6, 0.22], [0.8, 0.32], [0.95, 0.6]]), { weight: 54, fill: '#b98a4a', brush: Brushes.pattern({ shape: ROPE, gap: -0.45 }) }),
        stroked(row(0.84), { weight: 30, fill: RED, brush: Brushes.pattern({ shape: 'M 0 10 L 10 0 L 20 10 L 10 20 Z', gap: 0.3 }) }),
    ]));
}, [holdTail(0)]);

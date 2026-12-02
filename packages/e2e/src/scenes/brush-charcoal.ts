import { Brushes } from '@motionscript/sdk';
import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, INK, RED, BLUE, row, sheet, stroked } from './_strokes';

const CHALK = Brushes.stamp({ tip: 'chalk', spacing: 0.09, flow: 0.15, grain: { src: 'paper', scale: 2, depth: 0.9 } });

/** Charcoal and chalk: a ragged tip over coarse grain, and grain the tip drags. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(row(0.2, 0.12), { weight: 80, fill: INK, profile: [0.6, 1, 0.7], brush: CHALK }),
        stroked(row(0.5, 0.12), { weight: 90, fill: RED, brush: { ...CHALK, seed: 5 } }),
        stroked(row(0.8, 0.12), { weight: 80, fill: BLUE, brush: Brushes.stamp({ tip: 'round', spacing: 0.06, flow: 0.12, angleJitter: 0, grain: { src: 'canvas', scale: 2, anchor: 'tip' } }) }),
    ]));
}, [holdTail(0)]);

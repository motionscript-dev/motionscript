import { Brushes } from '@motionscript/sdk';
import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, GREEN, RED, LEAF, ring, sheet, stroked } from './_strokes';

/** Leaves scattered round a ring, differing in size, angle and shade. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(ring(0.5, 0.5, 0.36), { weight: 70, fill: GREEN, brush: Brushes.scatter({ shape: LEAF, gap: 0.16, size: 0.55, spread: 1.2, sizeJitter: 0.6, angleJitter: 80, colorJitter: 0.5, seed: 7 }) }),
        stroked(ring(0.5, 0.5, 0.36), { weight: 46, fill: RED, brush: Brushes.scatter({ shape: 'M -1 0 A 1 1 0 1 0 1 0 A 1 1 0 1 0 -1 0 Z', gap: 0.7, size: 0.28, spread: 1.6, sizeJitter: 0.4, seed: 31 }) }),
    ]));
}, [holdTail(0)]);

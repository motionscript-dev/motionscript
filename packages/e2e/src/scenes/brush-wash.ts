import { Brushes, Fills } from '@motionscript/sdk';
import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, GREEN, curve, sheet, stroked } from './_strokes';

const LEAVES: [number, number, string][] = [[0.2, 0.3, GREEN], [0.78, 0.26, '#3f8f86'], [0.1, 0.68, '#6f9a3a'], [0.9, 0.64, GREEN], [0.48, 0.08, '#4d8f4f']];

/** Watercolour leaves: translucent washes with darker edges, multiplied. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        ...LEAVES.map(([x, y, color], i) => stroked(curve([[0.5, 0.9], [0.5 + (x - 0.5) * 0.45, 0.9 + (y - 0.9) * 0.4], [0.5 + (x - 0.5) * 0.75, 0.9 + (y - 0.9) * 0.72], [x, y]]), {
            weight: 120, profile: 'leaf', fill: Fills.color(color, { blend: 'multiply', opacity: 0.8 }), brush: Brushes.wash({ edge: 0.6, pooling: 0.5, seed: 9 + i }),
        })),
    ]));
}, [holdTail(0)]);

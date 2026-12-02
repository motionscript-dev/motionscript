import { Brushes } from '@motionscript/sdk';
import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, PLUM, row, sheet, stroked } from './_strokes';

/** An image scattered along a path. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(row(0.3, 0.24), { weight: 120, fill: PLUM, brush: Brushes.scatter({ src: 'kingfisher.jpg', gap: 0.4, size: 0.6, spread: 0.8, sizeJitter: 0.4, angleJitter: 40, seed: 5 }) }),
        stroked(row(0.76, 0.24), { weight: 120, fill: PLUM, brush: Brushes.scatter({ src: 'logo.svg', tint: true, gap: 0.4, size: 0.5, spread: 0.6, angleJitter: 180, seed: 9 }) }),
    ]));
}, [holdTail(0)]);

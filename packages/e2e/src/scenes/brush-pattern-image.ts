import { Brushes } from '@motionscript/sdk';
import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, GREEN, row, sheet, stroked } from './_strokes';

/** An image tile repeated along a path. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(row(0.3, 0.2), { weight: 120, fill: GREEN, brush: Brushes.pattern({ src: 'cat.jpg' }) }),
        stroked(row(0.76, 0.2), { weight: 80, fill: GREEN, brush: Brushes.pattern({ src: 'logo.svg', gap: 0.4, tint: true }) }),
    ]));
}, [holdTail(0)]);

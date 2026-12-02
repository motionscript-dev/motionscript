import { Brushes } from '@motionscript/sdk';
import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, PLUM, row, sheet, stroked } from './_strokes';

/** An image stretched along a path, in its own colours and tinted. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(row(0.28, 0.2), { weight: 150, fill: PLUM, brush: Brushes.stretch({ src: 'kingfisher.jpg' }) }),
        stroked(row(0.74, 0.2), { weight: 110, fill: PLUM, brush: Brushes.stretch({ src: 'logo.svg', tint: true }) }),
    ]));
}, [holdTail(0)]);

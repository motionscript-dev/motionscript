import { Brushes, Fills } from '@motionscript/sdk';
import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, OCHRE, lines, sheet, stroked } from './_strokes';

const NIB = Brushes.nib({ angle: 75, ratio: 0.3 });

/** A chisel marker: flat strokes that darken where they cross. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(lines([[0.06, 0.32], [0.94, 0.34]]), { weight: 100, fill: Fills.color(OCHRE, { opacity: 0.55, blend: 'multiply' }), brush: NIB }),
        stroked(lines([[0.06, 0.7], [0.94, 0.66]]), { weight: 100, fill: Fills.color('#5fae86', { opacity: 0.55, blend: 'multiply' }), brush: NIB }),
        stroked(lines([[0.3, 0.06], [0.28, 0.94]]), { weight: 80, fill: Fills.color('#d87b8f', { opacity: 0.55, blend: 'multiply' }), brush: NIB }),
        stroked(lines([[0.7, 0.06], [0.72, 0.94]]), { weight: 80, fill: Fills.color('#7aa6d8', { opacity: 0.55, blend: 'multiply' }), brush: NIB }),
    ]));
}, [holdTail(0)]);

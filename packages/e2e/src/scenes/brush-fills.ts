import { Brushes, Fills } from '@motionscript/sdk';
import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, LEAF, row, sheet, stroked } from './_strokes';

/** Textured brushes over image, gradient and shader fills. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(row(0.2, 0.1), { weight: 80, fill: Fills.image('kingfisher.jpg', { fit: 'fill' }), brush: Brushes.bristle({ seed: 3 }) }),
        stroked(row(0.4, 0.1), { weight: 80, fill: Fills.linearGradient(['#d19a2a', '#7a3b66']), brush: Brushes.stamp({ tip: 'chalk', spacing: 0.09, flow: 0.2, grain: 'paper' }) }),
        stroked(row(0.62, 0.1), { weight: 70, fill: Fills.image('cat.jpg', { fit: 'fill' }), brush: Brushes.scatter({ shape: LEAF, gap: 0.2, size: 0.5, angleJitter: 70, colorJitter: 0.4, seed: 5 }) }),
        stroked(row(0.84, 0.1), { weight: 60, fill: Fills.linearGradient(['#2a4fa8', '#2f7d4f']), profile: 'taper', brush: Brushes.nib({ ratio: 0.2 }) }),
    ]));
}, [holdTail(0)]);

import { Brushes } from '@motionscript/sdk';
import { scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, INK, curve, ring, sheet, stroked } from './_strokes';

const PENCIL = Brushes.stamp({ tip: 'rough', spacing: 0.12, flow: 0.4, grain: 'paper', pressure: { size: 0.4, flow: 0.9 } });

/** A pencil: paper grain caught by light pressure and filled by heavy. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(ring(0.28, 0.5, 0.36), { weight: 9, fill: INK, profile: [0.5, 1, 0.5], brush: PENCIL }),
        ...Array.from({ length: 15 }, (_, i) => stroked(curve([[0.28 + i * 0.008, 0.82 - i * 0.004], [0.34 + i * 0.006, 0.66 - i * 0.008], [0.41 - i * 0.002, 0.46 + i * 0.004]]), { weight: 8, fill: INK, profile: [0.3, 0.9, 0.4], brush: { ...PENCIL, seed: 20 + i } })),
        ...Array.from({ length: 10 }, (_, i) => stroked(curve([[0.58 + i * 0.038, 0.2], [0.57 + i * 0.038, 0.5], [0.555 + i * 0.038, 0.82]]), { weight: 12, fill: INK, profile: [{ at: 0, width: 0.15 + i * 0.09 }, { at: 1, width: 1 }], brush: { ...PENCIL, seed: 50 + i } })),
    ]));
}, [holdTail(0)]);

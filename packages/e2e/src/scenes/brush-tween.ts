import { Brushes, type PathShape } from '@motionscript/sdk';
import { createRef, easeInOut, scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, INK, WAVE, sheet, stroked } from './_strokes';

const line = createRef<PathShape>();

/** A brush keeps its type and tweens its numbers. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(WAVE, { weight: 10, fill: INK, brush: Brushes.rough({ amplitude: 2, wavelength: 40, passes: 2, seed: 5 }) }, { ref: line }),
    ]));
}, [
    () => line().strokeTo({ data: { brush: { amplitude: 30 } }, duration: 1.2, easing: easeInOut('quad') }),
    holdTail(1.2),
]);

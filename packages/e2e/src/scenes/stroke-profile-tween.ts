import { type PathShape } from '@motionscript/sdk';
import { createRef, easeInOut, scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, INK, WAVE, sheet, stroked } from './_strokes';

const line = createRef<PathShape>();

/** A profile tweens to another with different stops. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        stroked(WAVE, { weight: 60, fill: INK, cap: 'round', profile: [0.1, 0.4, 0.1] }, { ref: line }),
    ]));
}, [
    () => line().strokeTo({ data: { profile: [0, 1, 0.2, 1, 0] }, duration: 1.2, easing: easeInOut('quad') }),
    holdTail(1.2),
]);

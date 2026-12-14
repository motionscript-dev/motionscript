import { Text } from '@motionscript/sdk';
import { createRef, easeOut, el, scene } from '../doc';
import { holdTail } from './_lib';

/** {@link Text} run `stroke`: one word in a sentence gets its own outline, distinct from its plain-fill neighbors. */
const para = createRef<Text>();
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(
        el(Text, {
            ref: para,
            text: 'Stay OUTLINED today',
            fontFamily: 'Inter',
            fontSize: 48,
            fontWeight: 700,
            fill: '#f4f6ff',
            opacity: 0,
            runs: [{ start: 5, end: 13, fill: 'transparent', stroke: { weight: 3, fill: 'accent' } }],
        }),
    );
}, [
    () => para().to({ data: { opacity: 1 }, duration: 0.8, easing: easeOut('quad') }),
    holdTail(0.8),
]);

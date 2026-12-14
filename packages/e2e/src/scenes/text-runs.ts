import { Text } from '@motionscript/sdk';
import { createRef, easeOut, el, scene } from '../doc';
import { holdTail } from './_lib';

/** {@link Text} `runs`: a sentence mixing default, bold/accent, and italic stretches in one node, fading in. */
const para = createRef<Text>();
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(
        el(Text, {
            ref: para,
            text: 'Motion Script makes styled text easy.',
            fontFamily: 'Inter',
            fontSize: 44,
            fill: '#f4f6ff',
            opacity: 0,
            runs: [
                { start: 20, end: 31, fontWeight: 800, fill: 'accent' },
                { start: 32, end: 36, fontStyle: 'italic', fill: 'primary' },
            ],
        }),
    );
}, [
    () => para().to({ data: { opacity: 1 }, duration: 0.8, easing: easeOut('quad') }),
    holdTail(0.8),
]);

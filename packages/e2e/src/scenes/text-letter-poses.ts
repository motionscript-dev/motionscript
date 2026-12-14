import { Text } from '@motionscript/sdk';
import { createRef, el, linear, scene } from '../doc';
import { holdTail } from './_lib';

/** `letters`: each letter posed on its own (moved, scaled, turned about its centre, faded, blurred), then `animateLetters` settling three of them. */
const word = createRef<Text>();
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(
        el(Text, {
            ref: word,
            text: 'POSED',
            fontFamily: 'Inter',
            fontSize: 140,
            fontWeight: 700,
            fill: '#f4f6ff',
            letters: [{ y: 0.3 }, { rotation: 30 }, { scale: 1.5 }, { opacity: 0.35 }, { blur: 0.08, x: 0.15 }],
        }),
    );
}, [
    1,
    () => word().animateLetters({ data: { ranges: [{ start: 0, end: 3 }] }, duration: 0.6, easing: linear() }),
    holdTail(1.6),
]);

import { Text } from '@motionscript/sdk';
import { createRef, el, linear, scene } from '../doc';
import { holdTail } from './_lib';

/** Letters stretched, slanted and tilted in depth; a text's own shadow, under tilted letters too; `animateLetters` lifting a word into a style with a shadow of its own; `change` fading one word into another. */
const line = createRef<Text>();
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(
        el(Text, {
            text: 'SLANT',
            y: 150,
            fontFamily: 'Inter',
            fontSize: 110,
            fontWeight: 800,
            fill: '#f4f6ff',
            letters: [{ skewX: 20 }, { scaleX: 1.6 }, { scaleY: 1.5 }, { skewY: 15 }, { rotationY: 55 }],
        }),
    );
    stage.add(
        el(Text, {
            text: 'Shadowed',
            y: -10,
            fontFamily: 'Inter',
            fontSize: 80,
            fontWeight: 700,
            fill: '#f4f6ff',
            shadow: { fill: '#000000', blur: 6, offset: { x: 6, y: -6 } },
            letters: [null, null, { rotationY: -60 }, { rotationX: 55 }, { rotationY: 180 }],
        }),
    );
    stage.add(
        el(Text, {
            ref: line,
            text: 'one letter lifts',
            y: -170,
            fontFamily: 'Inter',
            fontSize: 56,
            fontWeight: 600,
            fill: '#f4f6ff',
        }),
    );
}, [
    0.3,
    () => line().animateLetters({ data: { ranges: [{ start: 4, end: 10 }], y: 0.15, style: { fill: 'accent', shadow: { fill: '#4d7cff', blur: 4, offset: { x: 0, y: -8 } } } }, duration: 0.6, easing: linear() }),
    () => line().change({ data: { text: 'one letter fades', mode: 'fade' }, duration: 0.8, easing: linear() }),
    holdTail(1.7),
]);

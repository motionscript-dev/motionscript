import { Text } from '@motionscript/sdk';
import { createRef, easeOut, el, scene } from '../doc';
import { holdTail } from './_lib';

/** `staggerIn` with its default look (Blur rise): each letter rises half an em into place, fading in and sharpening, one after another. */
const title = createRef<Text>();
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(el(Text, { ref: title, text: 'Smooth rise', fontFamily: 'Inter', fontSize: 120, fontWeight: 700, fill: '#f4f6ff' }));
}, [
    () => title().staggerIn({ data: { spread: 0.4 }, duration: 1.4, easing: easeOut('cubic') }),
    holdTail(1.4),
]);

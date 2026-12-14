import { Rect } from '@motionscript/sdk';
import { createRef, easeOut, el, scene } from '../doc';
import { holdTail } from './_lib';

/** `staggerChildrenIn` on a row: the cards rise a quarter of their height into their slots, fading in and sharpening, left to right. */
const row = createRef<Rect>();
const card = (fill: string) => el(Rect, { width: 150, height: 200, fill, cornerRadius: 16 });
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(el(Rect, { ref: row, width: 'hug', height: 'hug', flow: 'horizontal', gap: 24, children: [card('primary'), card('accent'), card('primary'), card('accent')] }));
}, [
    () => row().staggerChildrenIn({ data: { spread: 0.5 }, duration: 1.4, easing: easeOut('cubic') }),
    holdTail(1.4),
]);

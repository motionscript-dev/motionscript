import { Rect, Text } from '@motionscript/sdk';
import { createRef, easeInOut, el, scene } from '../doc';
import { holdTail } from './_lib';

/**
 * Independent `scaleX`/`scaleY` on top of `scale`: a stroked card with a label squashes flat and stretches tall
 * (fill, stroke and text all distort, the layout does not), and beside it a stretched parent shears its turned
 * child into a rhombus.
 */
const card = createRef<Rect>();
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(
        el(Rect, { width: 'fill', height: 'fill', flow: 'freeform', align: { x: 0, y: 0 }, children: [
            el(Rect, {
                ref: card, width: 160, height: 160, cornerRadius: 20, fill: 'primary', x: -200,
                stroke: { weight: 6, fill: '#2c3344' }, align: { x: 0, y: 0 },
                children: [el(Text, { text: 'Boing', fontSize: 40, fontFamily: 'Inter', fill: '#ffffff' })],
            }),
            el(Rect, {
                width: 160, height: 160, fill: '#2c3344', x: 220, scaleX: 1.6, scaleY: 0.8,
                flow: 'freeform', align: { x: 0, y: 0 },
                children: [el(Rect, { width: 80, height: 80, fill: 'primary', rotation: 45 })],
            }),
        ] }),
    );
}, [
    () => card().scaleTo({ data: { scaleX: 1.5, scaleY: 0.6 }, duration: 0.5, easing: easeInOut('quad') }),
    () => card().scaleTo({ data: { scaleX: 0.75, scaleY: 1.4 }, duration: 0.5, easing: easeInOut('quad') }),
    holdTail(1),
]);

import { Rect } from '@motionscript/sdk';
import { createRef, easeInOut, el, scene } from '../doc';
import { holdTail } from './_lib';

/** `scaleTo` with `pivot: 'bottomCenter'` from a document row: the card grows and shrinks on its bottom edge, which stays on the floor line. */
const card = createRef<Rect>();
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(
        el(Rect, {
            width: 600,
            height: 400,
            flow: 'freeform',
            fill: 'transparent',
            children: [
                el(Rect, { width: 600, height: 4, y: -82, fill: 'accent' }),
                el(Rect, { ref: card, width: 160, height: 160, cornerRadius: 20, fill: 'primary' }),
            ],
        }),
    );
}, [
    () => card().scaleTo({ data: { scale: 1.4, pivot: 'bottomCenter' }, duration: 0.6, easing: easeInOut('quad') }),
    () => card().scaleTo({ data: { scale: 0.6, pivot: 'bottomCenter' }, duration: 0.6, easing: easeInOut('quad') }),
    holdTail(1.2),
]);

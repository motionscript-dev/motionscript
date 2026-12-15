import { Rect, Text } from '@motionscript/sdk';
import { createRef, el, linear, scene } from '../doc';

const slide = createRef<Rect>();
const spin = createRef<Rect>();
const grow = createRef<Rect>();
const word = createRef<Text>();

/**
 * Fast translation, rotation, scale and letter animation through the mid frame,
 * for an export that averages subframes (`sampling: { samples, shutter: true }`):
 * each must blur along its own path, an arc for the spin, a radial smear for the scale.
 * Without sampling it draws as any scene does.
 */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.add(
        el(Rect, { width: 'fill', height: 'fill', flow: 'freeform', align: { x: 0, y: 0 }, children: [
            el(Rect, { ref: slide, width: 140, height: 90, cornerRadius: 12, fill: 'primary', x: -380, y: -170 }),
            el(Rect, { ref: spin, width: 150, height: 150, cornerRadius: 10, fill: 'accent', x: -290, y: 110, rotation: 0 }),
            el(Rect, { ref: grow, width: 90, height: 90, cornerRadius: 8, fill: '#f2c14e', x: 0, y: 110, scale: 0.2 }),
            el(Text, {
                ref: word, text: 'BLUR', fontFamily: 'Inter', fontSize: 96, fontWeight: 800, fill: '#f4f6ff', x: 280, y: 110,
                letters: [{ y: -1.4 }, { rotation: -180 }, { scale: 2 }, { x: 0.8 }],
            }),
        ] }),
    );
}, [
    0.7,
    [
        () => slide().to({ data: { x: 380 }, duration: 0.6, easing: linear() }),
        () => spin().to({ data: { rotation: 360 }, duration: 0.6, easing: linear() }),
        () => grow().to({ data: { scale: 3 }, duration: 0.6, easing: linear() }),
        () => word().animateLetters({ data: { ranges: [{ start: 0, end: 4 }] }, duration: 0.6, easing: linear() }),
    ],
    0.7,
]);

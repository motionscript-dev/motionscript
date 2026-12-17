import { Brushes, Sketch, type SketchStrokeInput } from '@motionscript/sdk';
import { createRef, el, scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, INK, BLUE, sheet } from './_strokes';

const STROKES: SketchStrokeInput[] = Array.from({ length: 300 }, (_, s) => ({
    pen: s % 3 ? 'pencil' : 'ink',
    points: Array.from({ length: 120 }, (_, i) => [
        -0.45 + i * 0.0075,
        Math.sin(i / 9 + s * 0.7) * 0.06 + (s / 300 - 0.5) * 0.8,
        0.4 + 0.5 * Math.abs(Math.sin(i / 13 + s)),
        s * 40 + i * 2,
    ] as const),
}));

const sketch = createRef<Sketch>();
/** Three hundred strokes of pencil and ink, drawn on and then held: what a dense drawing costs a frame. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        el(Sketch, {
            ref: sketch, width: 720, height: 500, end: 0, strokes: STROKES,
            pens: {
                pencil: { weight: 10, fill: INK, cap: 'round', brush: Brushes.stamp({ tip: 'rough', spacing: 0.12, flow: 0.3, grain: 'paper', pressure: { size: 0.4, flow: 0.8 } }) },
                ink: { weight: 6, fill: BLUE, cap: 'round' },
            },
        }),
    ]));
}, [
    () => sketch().progressTo({ data: { end: 1, pace: 'recorded' }, duration: 1.5 }),
    holdTail(1.5),
]);

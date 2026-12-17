import { Brushes, Sketch, type SketchStrokeInput } from '@motionscript/sdk';
import { createRef, el, scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, INK, sheet } from './_strokes';

const wave = (y: number, from: number, to: number, tilt: (t: number) => number, ms: number): SketchStrokeInput => ({
    pen: 'pencil',
    points: Array.from({ length: 40 }, (_, i) => {
        const t = i / 39;
        return [-0.42 + 0.84 * t, y + Math.sin(t * 9) * 0.04, from + (to - from) * t, ms + i * 20, tilt(t)] as const;
    }),
});

// Hatching back and forth: each pass lays more graphite where it crosses the last.
const hatch: SketchStrokeInput = {
    pen: 'pencil',
    points: Array.from({ length: 24 }, (_, i) => [-0.3 + 0.026 * i, i % 2 ? -0.42 : -0.18, 0.7, 3000 + i * 40] as const),
};

const sketch = createRef<Sketch>();
/** A pencil leaning over as it goes, wider and fainter, beside one held upright, and hatching that builds where it crosses. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        el(Sketch, {
            ref: sketch, width: 720, height: 500, strokes: [
                wave(0.32, 0.8, 0.8, () => 0, 0),
                wave(0.1, 0.8, 0.8, (t) => t, 1000),
                wave(-0.08, 0.3, 1, (t) => 1 - t, 2000),
                hatch,
            ],
            pens: { pencil: { weight: 14, fill: INK, cap: 'round', brush: Brushes.stamp({ tip: 'rough', spacing: 0.12, flow: 0.3, grain: 'paper', pressure: { size: 0.4, flow: 0.8 } }) } },
        }),
    ]));
}, [holdTail(0)]);

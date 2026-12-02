import { Brushes, Sketch, type SketchStrokeInput } from '@motionscript/sdk';
import { createRef, el, scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, INK, GREEN, RED, LEAF, sheet } from './_strokes';

const STROKES: SketchStrokeInput[] = [
    { pen: 'ink', points: [[0, 0.45, 1, 0], [0.01, 0.2, 0.8, 120], [-0.01, 0, 0.6, 240], [0.04, -0.22, 0.4, 360], [0.08, -0.36, 0.05, 460]] },
    { pen: 'ink', points: [[0, 0.1, 0.6, 600], [-0.08, -0.06, 0.4, 700], [-0.14, -0.2, 0.05, 800]] },
    { pen: 'ink', points: [[0.02, -0.04, 0.5, 900], [0.1, -0.14, 0.3, 980], [0.17, -0.2, 0.05, 1060]] },
    { pen: 'leaf', points: [[-0.2, -0.24, 1, 1200], [-0.06, -0.38, 1, 1320], [0.1, -0.42, 1, 1440], [0.22, -0.26, 1, 1560]] },
    { pen: 'chalk', points: [[-0.4, 0.44, 0.6, 1700], [-0.1, 0.4, 1, 1800], [0.2, 0.43, 1, 1900], [0.42, 0.4, 0.5, 2000]] },
    { erase: true, weight: 26, points: [[-0.2, 0.44, 1, 2200], [0.22, 0.4, 1, 2400]] },
    { pen: 'ink', stroke: { fill: RED, weight: 34 }, points: [[0.34, -0.34, 1, 2600]] },
];

const sketch = createRef<Sketch>();
/** A freehand drawing: pens, pressure, an eraser and a dot, drawn on at the pace it was recorded. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        el(Sketch, {
            ref: sketch, width: 720, height: 500, end: 0, strokes: STROKES,
            pens: {
                ink: { weight: 22, fill: INK, cap: 'round' },
                leaf: { weight: 80, fill: GREEN, brush: Brushes.scatter({ shape: LEAF, gap: 0.2, size: 0.45, angleJitter: 80, colorJitter: 0.5, seed: 2 }) },
                chalk: { weight: 40, fill: INK, brush: Brushes.stamp({ tip: 'chalk', spacing: 0.09, flow: 0.2, grain: 'paper' }) },
            },
        }),
    ]));
}, [
    () => sketch().progressTo({ data: { end: 1, pace: 'recorded' }, duration: 1.5 }),
    holdTail(1.5),
]);

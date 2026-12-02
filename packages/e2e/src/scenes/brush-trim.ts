import { Brushes, type PathShape, type StrokeProp } from '@motionscript/sdk';
import { createRef, scene } from '../doc';
import { holdTail } from './_lib';
import { PAPER, INK, RED, BLUE, GREEN, OCHRE, LEAF, row, sheet, stroked } from './_strokes';

const STROKES: StrokeProp[] = [
    { weight: 26, fill: INK, profile: 'taper' },
    { weight: 36, fill: BLUE, brush: Brushes.rough({ amplitude: 5, passes: 2 }) },
    { weight: 50, fill: RED, brush: Brushes.bristle({ seed: 4 }) },
    { weight: 60, fill: GREEN, brush: Brushes.scatter({ shape: LEAF, gap: 0.2, angleJitter: 80, colorJitter: 0.4, seed: 7 }) },
    { weight: 50, fill: INK, brush: Brushes.stamp({ tip: 'chalk', spacing: 0.09, flow: 0.15, grain: 'paper' }) },
    { weight: 60, fill: OCHRE, brush: Brushes.wash({ seed: 3 }) },
];
const refs = STROKES.map(() => createRef<PathShape>());

/** Every kind of brush written on, its marks staying where they are. */
export default scene((stage) => {
    stage.set({ fill: PAPER });
    stage.add(sheet([
        ...STROKES.map((stroke, i) => stroked(row(0.1 + i * 0.16, 0.08), stroke, { end: 0.15, ref: refs[i] })),
    ]));
}, [
    ...[refs.map((ref) => () => ref().progressTo({ data: { end: 1 }, duration: 1.4 }))],
    holdTail(1.4),
]);

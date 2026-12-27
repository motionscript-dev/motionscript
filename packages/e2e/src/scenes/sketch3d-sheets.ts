import { Box3D, Canvas3D, Group3D, Sketch3D, type SketchStrokeInput } from '@motionscript/sdk';
import { easeInOut, el, scene, variableTo } from '../doc';
import { holdTail } from './_lib';
import { GREEN, INK, PAPER, RED } from './_strokes';

const loop = (cx: number, cy: number, rx: number, ry: number, turns: number, n: number, pressure: (t: number) => number) =>
    Array.from({ length: n + 1 }, (_, i) => {
        const t = i / n, a = t * turns * Math.PI * 2;
        return [cx + Math.cos(a) * rx + t * 0.12, cy + Math.sin(a) * ry, pressure(t)] as const;
    });

/** Crossing pens, pressure, a dot, and see-through ink that runs over itself. */
const DRAWING: SketchStrokeInput[] = [
    { pen: 'ink', points: loop(-0.28, 0.12, 0.12, 0.22, 3, 60, (t) => 0.25 + 0.75 * Math.sin(t * Math.PI)) },
    { pen: 'red', points: [[-0.46, -0.3], [-0.2, 0.36], [0, -0.3], [0.22, 0.36], [0.44, -0.3]] },
    { pen: 'green', points: [[-0.46, 0.05], [-0.1, -0.05], [0.2, 0.08], [0.46, -0.02]] },
    { pen: 'marker', points: loop(0.12, -0.05, 0.14, 0.26, 2, 40, () => 1) },
    { pen: 'marker', points: [[-0.4, -0.4], [0.4, 0.4]] },
    { pen: 'ink', points: [[0.4, 0.34]], stroke: { weight: 40 } },
];

/** One sheet of ink seen from in front, from the side and from behind, with a box through it and a second sheet across it. */
export default scene((stage) => {
    stage.set({ fill: 'bg' });
    stage.variable('turn', 0);
    stage.add(el(Canvas3D, {
        width: 900, height: 500, cornerRadius: 16, fill: PAPER,
        orbit: 90, elevation: 12, distance: 6.5, fov: 34, ground: -1.3,
        lights: [{ type: 'sun', intensity: 0.9, orbit: 50, elevation: 50 }],
        children: [
            el(Group3D, { rotation: [0, '=[turn]', 0] as never, children: [
                el(Sketch3D, {
                    strokes: DRAWING,
                    pens: {
                        ink: { weight: 14, fill: INK }, red: { weight: 12, fill: RED }, green: { weight: 22, fill: GREEN },
                        marker: { weight: 26, fill: { type: 'solid', color: '#2f6fed', opacity: 0.4 } },
                    },
                }),
                el(Sketch3D, {
                    width: 2, height: 2, rotationY: 90, position: [-1.2, 0, 0], pens: { ring: { weight: 16, fill: '#8a4bd6' } },
                    strokes: [{ pen: 'ring', points: loop(-0.06, 0, 0.4, 0.4, 1, 24, () => 1) }],
                }),
                el(Box3D, { width: 0.6, height: 0.6, depth: 0.6, position: [0.9, -0.4, 0.2], fill: '#e8b84a' }),
            ] }),
        ],
    }));
}, [
    () => variableTo('turn', 180, 1.4, easeInOut('quad')),
    holdTail(1.4),
]);

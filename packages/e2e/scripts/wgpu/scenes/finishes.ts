import { createRequire } from 'node:module';
import { Box3D, Canvas3D, Ellipse, Rect, Sphere3D } from '@motionscript/sdk';
import { createRef, easeInOut, el, scene } from '../../../src/doc';
import { holdTail } from '../../../src/scenes/_lib';

const require = createRequire(import.meta.url);

/** The default themes' own finishes: one function each, laid on flat shapes and on solids that turn under it. */
const finishOf = (id: string) => {
    const theme = require(`@motionscript/sdk/themes/${id}.theme.json`) as { colors: { id: string; value: string }[]; finishes: Record<string, string>[] };
    const { source, ink, paper, outline } = theme.finishes[0];
    const color = (name: string) => theme.colors.find((entry) => entry.id === name)?.value ?? name;
    return { source, ink: color(ink), paper: color(paper), outline };
};

const FINISHES = [['printed-atlas', '#4f7fe0'], ['engraving', '#1d5c4a'], ['woodblock', '#c8452d'], ['field-notebook', '#e09a3a'], ['drafting-table', '#2b3a42'], ['chalkboard', '#e8d27a']] as const;
const boxes = FINISHES.map(() => createRef<Box3D>());

export default scene((stage) => {
    stage.set({ fill: '#f4efe2' });
    FINISHES.forEach(([theme, fill], i) => {
        const finish = finishOf(theme) as never;
        const x = -400 + i * 160;
        stage.add(el(Rect, { x, y: 180, width: 120, height: 110, fill, finish }));
        stage.add(el(Ellipse, { x, y: 50, width: 120, height: 110, fill, finish }));
        stage.add(
            el(Canvas3D, {
                x, y: -130, width: 156, height: 240, orbit: 90, elevation: 20, distance: 5.5, fov: 40,
                lights: [{ type: 'sky', intensity: 0.6 }, { type: 'sun', intensity: 2.6, orbit: 130, elevation: 45, shadow: true }],
                children: [
                    el(Sphere3D, { position: [0, 0.85, 0], radius: 0.8, fill, finish }),
                    el(Box3D, { ref: boxes[i], position: [0, -0.9, 0], width: 1.15, height: 1.15, depth: 1.15, rotation: [0, 20, 0], fill, finish }),
                ],
            }),
        );
    });
}, [
    boxes.map((box) => () => box().to({ data: { rotation: [0, 110, 0] }, duration: 1.4, easing: easeInOut('quad') })),
    holdTail(1.4),
]);

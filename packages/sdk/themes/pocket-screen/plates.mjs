import { arrow, bars, command, disc, held, label, moving, node, rect, solid, stage, text, wordsIn } from '../plates.mjs';

const say = wordsIn({ size: 128, line: 1, note: 32 });

/** A window: a hard shadow, a striped title bar with its name on it, and what it shows. */
const pane = (id, x, y, w, h, name, inside = []) => [
    rect(`${id}-shadow`, 'bar', x + 14, y - 14, w, h),
    rect(id, 'panel', x, y, w, h),
    ...[-14, -4, 6, 16].map((d, i) => rect(`${id}-stripe-${i}`, 'bar', x, y + h / 2 - 33 + d, w - 40, 4)),
    rect(`${id}-tab`, 'tab', x, y + h / 2 - 32, name.length * 19 + 40, 46),
    label(`${id}-name`, x, y + h / 2 - 32, name, { fill: 'ink' }),
    rect(`${id}-rule`, 'bar', x, y + h / 2 - 66, w, 5),
    ...inside,
];

const knot = () => solid('knot', 'torus-knot3d', { radius: 1.05, thickness: 0.36, segments: 200, fill: 'ink' });

export const object = held([
    ...pane('window', 430, 0, 860, 900, 'KNOT.3D', [stage('bench', { x: 430, y: -34, width: 840, height: 820, orbit: 90, elevation: 10, distance: 8.4 }, [knot()])]),
    ...say('A knot with\nno ends', 'Pull any part of it\nand it stays a knot.', { width: 780 }),
]);

export const place = held([
    ...pane('window', 430, 0, 860, 900, 'EARTH', [node('globe', 'geoGlobe', { variant: 'solid', x: 430, y: -34, width: 740, height: 740, longitude: 14, latitude: 8, detail: 0.35 })]),
    ...say('The day has\nan edge', 'It crosses the equator at\n1,670 kilometres an hour.', { width: 780 }),
]);

export const data = held([
    text('title', 'title', -840, 400, 1700, 'Each bit doubles it'),
    ...pane('window', 0, -90, 1680, 760, 'VALUES'),
    bars('values', [['1 bit', 2], ['2 bits', 4], ['3 bits', 8], ['4 bits', 16], ['5 bits', 32]], 4, { x: 0, y: -130, width: 1540, height: 620 }),
]);

export const diagram = held([
    text('title', 'title', -840, 400, 1700, 'What a game does all day'),
    ...pane('read', -600, -60, 480, 500, 'READ', [node('pad', 'polygon', { variant: 'shape', x: -600, y: -90, width: 250, height: 250, sides: 4 })]),
    arrow('to-think', [-335, -60], [-262, -60]),
    ...pane('think', 0, -60, 480, 500, 'THINK', [disc('state', 'highlight', 0, -90, 250, { stroke: { weight: 5, fill: 'accent' } })]),
    arrow('to-draw', [265, -60], [338, -60]),
    ...pane('draw', 600, -60, 480, 500, 'DRAW', [rect('picture', 'shape', 600, -90, 260, 220)]),
    text('note', 'label', -840, -430, 1200, 'Sixty times a second.'),
]);

const typed = { kind: 'linear' };

// The window is one group, so it can open: 860 by 900, drawn about its own centre.
export const motion = moving(6, [
    node('window', 'canvas2d', { x: 430, y: 0, width: 920, height: 960, fill: [], scale: 0.001 }, pane('pane', 0, 0, 860, 900, 'KNOT.3D', [
        stage('bench', { x: 0, y: -34, width: 840, height: 820, orbit: 20, elevation: 24, distance: 8.4 }, [knot()]),
    ])),
    ...say('A knot with\nno ends', 'Pull any part of it\nand it stays a knot.', { width: 780, props: { end: 0 } }),
], [
    // Four sizes and no easing between them, as the machine would do it.
    ...[0.25, 0.5, 0.8, 1].map((scale, i) => command('scaleTo', 'window', 0.2 + i * 0.1, 0, { scale }, typed)),
    command('orbitTo', 'bench', 0.5, 5.5, { orbit: 90, elevation: 10, distance: 8.4 }, { kind: 'out', args: 'sine' }),
    command('progressTo', 'title', 1, 1, { end: 1 }, typed),
    command('progressTo', 'note', 2.2, 1.4, { end: 1 }, typed),
]);

import { arrow, bars, command, held, label, moving, node, path, stage, text } from '../plates.mjs';

/** Where the last lesson was wiped off, and the title with its yellow line. */
const board = (title, width) => [
    node('wipe-a', 'ellipse', { x: -420, y: 180, width: 1150, height: 260, rotation: 14, fill: 'ink/5', blur: 60 }),
    node('wipe-b', 'ellipse', { x: 480, y: -240, width: 1000, height: 300, rotation: -12, fill: 'ink/5', blur: 60 }),
    text('title', 'title', -840, 380, 1640, title),
    path('underline', 'line', [[-836, 290], [-836 + width * 0.35, 302], [-836 + width * 0.7, 284], [-836 + width, 298]], { stroke: { weight: 9, fill: 'accent', cap: 'round', brush: { type: 'stamp', tip: 'chalk', spacing: 0.12 } } }, { curve: true }),
];

const solids = [
    node('cone', 'cone3d', { variant: 'solid', radius: 1, height: 2, x: -1.9, segments: 128, fill: 'accent' }),
    node('cylinder', 'cylinder3d', { variant: 'solid', radius: 1, height: 2, x: 1.9, segments: 128 }),
];

export const object = held([
    ...board('Three cones fill one cylinder', 1290),
    stage('bench', { x: 0, y: -110, height: 780, orbit: 90, elevation: 18, zoom: 8.2 }, solids),
    label('times', 0, -90, '× 3 =', { variant: 'heading' }),
]);

export const place = held([
    ...board('Brazil touches ten neighbours', 1330),
    node('country', 'geoBorder', { variant: 'shape', x: 340, y: -120, width: 900, height: 760, iso: ['BR'], detail: 0.35 }),
    text('note', 'body', -840, 60, 560, 'In South America, only Chile and Ecuador do not.'),
]);

export const data = held([
    ...board('Doubling runs away from you', 1240),
    bars('powers', [['1st', 2], ['2nd', 4], ['3rd', 8], ['4th', 16], ['5th', 32]], 4, { x: 0, y: -160, width: 1600, height: 700 }),
]);

export const diagram = held([
    ...board('Why the wind blows', 900),
    node('sun', 'ellipse', { variant: 'highlight', x: -600, y: -70, width: 270, height: 270 }), label('sun-name', -600, -270, 'Sun heats land'),
    arrow('a', [-420, -70], [-210, -70]),
    node('air', 'rect', { variant: 'shape', x: 0, y: -70, width: 290, height: 230, fill: 'secondary' }), label('air-name', 0, -270, 'Warm air rises'),
    arrow('b', [190, -70], [400, -70]),
    node('wind', 'triangle', { variant: 'shape', x: 600, y: -70, width: 290, height: 250, fill: 'sky' }), label('wind-name', 600, -270, 'Cool air moves in'),
]);

const draw = { kind: 'inOut', args: 'sine' };

export const motion = moving(6, [
    ...board('Three cones fill one cylinder', 1290).map((row) => (row.id === 'title' || row.id === 'underline' ? { ...row, props: { ...row.props, end: 0 } } : row)),
    stage('bench', { x: 0, y: -110, height: 780, orbit: 90, elevation: 18, zoom: 8.2, opacity: 0 }, solids),
    label('times', 0, -90, '× 3 =', { variant: 'heading', end: 0 }),
], [
    command('progressTo', 'title', 0.2, 1.3, { end: 1 }, draw),
    command('progressTo', 'underline', 1.5, 0.6, { end: 1 }, draw),
    command('fadeTo', 'bench', 2, 0.9, { opacity: 1 }, draw),
    command('orbitTo', 'bench', 2, 3.6, { orbit: 112, elevation: 18, zoom: 8.2 }, draw),
    command('progressTo', 'times', 3.4, 0.6, { end: 1 }, draw),
]);

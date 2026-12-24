import { arrow, bars, command, held, label, moving, node, stage, strokes, text } from '../plates.mjs';

const range = (from, to, step) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);

/** The sheet: a grid, the border and the title block. */
const sheet = (title) => [
    strokes('grid', 'line', [
        ...range(-900, 900, 60).map((x) => [[x, 480], [x, -480]]),
        ...range(-480, 480, 60).map((y) => [[-900, y], [900, y]]),
    ], { stroke: { weight: 1.5, fill: 'rule' } }),
    strokes('border', 'line', [[[-900, 480], [900, 480], [900, -480], [-900, -480], [-900, 480]], [[-900, 330], [0, 330], [0, 480]]]),
    text('title', 'title', -850, 405, 820, title),
];
const red = { stroke: { weight: 2, fill: 'accent', dash: [28, 8, 6, 8] } };
const thin = { stroke: { weight: 2, fill: 'accent' } };

const flange = [
    node('plate', 'cylinder3d', { variant: 'solid', radius: 1.6, height: 0.42, y: -0.6, segments: 96 }),
    node('hub', 'cylinder3d', { variant: 'solid', radius: 0.8, height: 1.3, y: 0.24, segments: 96 }),
    node('collar', 'cylinder3d', { variant: 'solid', radius: 1, height: 0.26, y: 0.95, segments: 96 }),
];

export const object = held([
    ...sheet('Flanged hub'),
    stage('bench', { x: 260, y: -40, height: 800, orbit: 120, elevation: 24, zoom: 6.6 }, flange),
    strokes('axis', 'line', [[[260, 270], [260, -400]]], red),
    strokes('width', 'line', [[[-82, -400], [602, -400]], [[-82, -380], [-82, -420]], [[602, -380], [602, -420]]], thin),
    label('size', 260, -440, 'Ø 320'),
    text('note', 'body', -850, 180, 560, 'Turned from one bar. The collar seats the bearing.'),
]);

export const place = held([
    ...sheet('Italy, 1:5 000 000'),
    node('coast', 'geoBorder', { variant: 'shape', x: 300, y: -20, width: 1000, height: 860, iso: ['IT'], detail: 0.7 }),
    strokes('parallel', 'line', [[[-240, 66], [840, 66]], [[208, 440], [208, -440]]], red),
    label('lat', -330, 66, '42° N'),
    text('note', 'body', -850, 180, 520, 'Coast traced at one scale; every bearing taken from Rome.'),
]);

export const data = held([
    ...sheet('Density, g/cm³'),
    bars('density', [['Water', 1], ['Aluminium', 2.7], ['Iron', 7.9], ['Gold', 19.3]], 3, { x: 0, y: -90, width: 1560, height: 700 }),
]);

const part = (id, x, y, name, props) => [
    node(id, 'rect', { variant: 'shape', x, y, width: 300, height: 180, ...props }), label(`${id}-name`, x, y - 125, name),
];

export const diagram = held([
    ...sheet('Signal path'),
    ...part('sensor', -620, 60, 'Sensor'), ...part('filter', -160, 60, 'Filter'),
    ...part('drive', 300, 60, 'Drive', { variant: 'highlight' }),
    node('motor', 'ellipse', { variant: 'shape', x: 700, y: 60, width: 200, height: 200 }), label('motor-name', 700, -65, 'Motor'),
    arrow('a', [-470, 60], [-318, 60]), arrow('b', [-10, 60], [142, 60]), arrow('c', [450, 60], [592, 60]),
    strokes('feedback', 'line', [[[700, -110], [700, -290], [-620, -290], [-620, -110]]], red),
    label('feedback-name', 40, -330, 'Position, 1 kHz'),
]);

const draw = { kind: 'inOut', args: 'cubic' };

export const motion = moving(6, [
    ...sheet('Flanged hub').map((row) => (row.id === 'title' ? { ...row, props: { ...row.props, end: 0 } } : { ...row, props: { ...row.props, end: 0 } })),
    stage('bench', { x: 260, y: -40, height: 800, orbit: 80, elevation: 24, zoom: 6.6, opacity: 0 }, flange),
    strokes('axis', 'line', [[[260, 270], [260, -400]]], { ...red, end: 0 }),
    strokes('width', 'line', [[[-82, -400], [602, -400]], [[-82, -380], [-82, -420]], [[602, -380], [602, -420]]], { ...thin, end: 0 }),
    label('size', 260, -440, 'Ø 320', { opacity: 0 }),
], [
    command('progressTo', 'grid', 0, 1, { end: 1 }, draw),
    command('progressTo', 'border', 0.3, 1, { end: 1 }, draw),
    command('progressTo', 'title', 0.9, 0.8, { end: 1 }, { kind: 'linear' }),
    command('fadeTo', 'bench', 1.3, 0.4, { opacity: 1 }, draw),
    command('orbitTo', 'bench', 1.3, 2.4, { orbit: 120, elevation: 24, zoom: 6.6 }, draw),
    command('progressTo', 'axis', 3.5, 0.5, { end: 1 }, draw),
    command('progressTo', 'width', 3.9, 0.6, { end: 1 }, draw),
    command('fadeTo', 'size', 4.4, 0.3, { opacity: 1 }, draw),
]);

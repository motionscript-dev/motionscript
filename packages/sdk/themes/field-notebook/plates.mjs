import { bars, command, held, label, moving, node, path, stage, text } from '../plates.mjs';

const pencil = { stroke: { weight: 2, fill: 'muted', cap: 'round', dash: [14, 10], brush: { type: 'rough', amplitude: 1.5, wavelength: 50 } } };
const leader = (id, from, to, props) => path(id, 'line', [from, [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2 + 14], to], { ...pencil, ...props }, { curve: true });

const caffeine = node('caffeine', 'smallMolecule', { variant: 'solid', molecule: 'CFF' });

export const object = held([
    stage('bench', { x: 330, y: -20, orbit: 100, elevation: 16, zoom: 1.75 }, [caffeine]),
    text('title', 'title', -840, 300, 760, 'What wakes you up'),
    text('note', 'body', -840, 40, 520, 'Caffeine, drawn as the bean makes it: twenty-four atoms, four of them nitrogen.'),
    leader('to-ring', [560, 330], [420, 130]), label('ring', 640, 370, 'two rings'),
    leader('to-methyl', [-90, -350], [40, -210]), label('methyl', -150, -390, 'a methyl arm'),
]);

export const place = held([
    node('island', 'geoBorder', { variant: 'shape', x: 330, y: 0, width: 1040, height: 860, iso: ['IS'], detail: 0.7 }),
    text('title', 'title', -840, 330, 760, 'An island on a seam'),
    text('note', 'body', -840, 110, 460, 'Iceland grows two centimetres wider every year.'),
    leader('to-coast', [780, 430], [560, 250]), label('coast', 760, 460, 'ice to the north'),
]);

export const data = held([
    text('title', 'title', -840, 370, 1500, 'How long an egg waits'),
    text('note', 'body', -840, 250, 1200, 'Days from laying to hatching.'),
    bars('days', [['Hen', 21], ['Duck', 28], ['Goose', 30], ['Ostrich', 42]], 3, { x: 0, y: -160, width: 1640, height: 640 }),
]);

const stagePart = (id, x, y, w, h, name, props) => [
    node(id, 'ellipse', { variant: 'shape', x, y, width: w, height: h, ...props }), label(`${id}-name`, x, y - h / 2 - 46, name),
];
const bend = (id, from, to) => leader(id, from, to, { stroke: { ...pencil.stroke, weight: 3, fill: 'ink' } });

export const diagram = held([
    text('title', 'title', -840, 370, 1600, 'Four lives of a butterfly'),
    ...stagePart('egg', -660, -90, 130, 170, 'egg', { fill: 'sand' }), bend('a', [-560, -70], [-430, -70]),
    ...stagePart('caterpillar', -250, -90, 300, 130, 'caterpillar'), bend('b', [-70, -70], [50, -70]),
    ...stagePart('chrysalis', 170, -90, 150, 300, 'chrysalis', { fill: 'secondary' }), bend('c', [280, -70], [410, -70]),
    ...stagePart('butterfly', 640, -90, 380, 300, 'butterfly', { variant: 'highlight' }),
]);

const slow = { kind: 'inOut', args: 'sine' };

export const motion = moving(6, [
    stage('bench', { x: 330, y: -20, orbit: 60, elevation: 16, zoom: 2.2, opacity: 0 }, [caffeine]),
    text('title', 'title', -840, 300, 760, 'What wakes you up', { end: 0 }),
    text('note', 'body', -840, 40, 520, 'The pen writes, the wash settles, and the names come last.', { opacity: 0 }),
    leader('to-ring', [560, 330], [420, 130], { end: 0 }), label('ring', 640, 370, 'two rings', { opacity: 0 }),
], [
    command('progressTo', 'title', 0.2, 1.4, { end: 1 }, slow),
    command('fadeTo', 'bench', 1, 1.2, { opacity: 1 }, slow),
    command('orbitTo', 'bench', 1, 4.4, { orbit: 100, elevation: 16, zoom: 1.75 }, slow),
    command('fadeTo', 'note', 2.2, 0.9, { opacity: 1 }, slow),
    command('progressTo', 'to-ring', 4.4, 0.6, { end: 1 }, slow),
    command('fadeTo', 'ring', 4.9, 0.5, { opacity: 1 }, slow),
]);

import { arrow, bars, command, held, label, moving, node, stage, text } from '../plates.mjs';

export const object = held([
    stage('bench', { x: 460, orbit: 114, elevation: 14, zoom: 10.4 }, [
        node('hemoglobin', 'macroMolecule', { variant: 'solid', structure: '2DN2' }),
    ]),
    text('title', 'title', -860, 190, 760, 'Four seats for oxygen'),
    text('note', 'body', -860, -70, 560, 'Hemoglobin folds four chains round four rings of iron.'),
]);

export const place = held([
    stage('sky', { x: 420, orbit: 90, elevation: 0, zoom: 4.5 }, [
        node('globe', 'geoGlobe3d', { variant: 'solid', longitude: 84, latitude: 24, highlight: ['NP'], detail: 0.7 }),
    ]),
    text('title', 'title', -860, 170, 720, 'Where the plates meet'),
    text('note', 'body', -860, -90, 560, 'India still pushes north, and Nepal rises on the seam.'),
]);

export const data = held([
    text('title', 'title', -860, 350, 1500, 'Earth is the largest rock'),
    text('note', 'body', -860, 235, 1200, 'Radius of the four rocky planets, in kilometres.'),
    bars('radii', [['Mercury', 2440], ['Mars', 3390], ['Venus', 6052], ['Earth', 6371]], 3, { x: 0, y: -170, width: 1720, height: 640, colors: ['secondary', 'accent'] }),
]);

const step = (id, x, name, type, props) => [node(id, type, { variant: 'shape', x, y: 0, width: 300, height: 300, ...props }), label(`${id}-name`, x, -220, name)];

export const diagram = held([
    text('title', 'title', -860, 370, 1500, 'How a mountain is made'),
    ...step('press', -600, 'Plates press', 'ellipse', { fill: 'secondary' }),
    arrow('a', [-410, 0], [-200, 0]),
    ...step('fold', 0, 'Rock folds', 'rect', { fill: 'sun' }),
    arrow('b', [190, 0], [400, 0]),
    ...step('rise', 600, 'A peak rises', 'triangle', { variant: 'highlight' }),
]);

const out = { kind: 'out', args: 'cubic' };
const move = { kind: 'inOut', args: 'cubic' };

export const motion = moving(6, [
    stage('bench', { x: 460, orbit: 60, elevation: 14, zoom: 15 }, [
        node('hemoglobin', 'macroMolecule', { variant: 'solid', structure: '2DN2' }),
    ]),
    text('title', 'title', -860, 150, 760, 'Four seats for oxygen', { opacity: 0 }),
    text('note', 'body', -860, -110, 560, 'One unbroken push, and then the words.', { opacity: 0 }),
], [
    command('orbitTo', 'bench', 0, 3.4, { orbit: 114, elevation: 14, zoom: 10.4 }, move),
    command('fadeTo', 'title', 2.2, 0.5, { opacity: 1 }, out),
    command('moveTo', 'title', 2.2, 0.7, { x: -480, y: 190 }, out),
    command('fadeTo', 'note', 2.5, 0.5, { opacity: 1 }, out),
    command('moveTo', 'note', 2.5, 0.7, { x: -580, y: -70 }, out),
    command('orbitTo', 'bench', 3.4, 2.6, { orbit: 124, elevation: 12, zoom: 10.4 }, { kind: 'out', args: 'sine' }),
]);

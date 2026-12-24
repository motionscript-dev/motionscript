import { bars, command, held, label, moving, node, path, stage, strokes, text } from '../plates.mjs';

const arc = (x, y, r) => Array.from({ length: 13 }, (_, i) => [x - r * Math.cos((i / 12) * Math.PI), y + r * 0.72 * Math.sin((i / 12) * Math.PI)]);

/** Seigaiha, the pattern of overlapping waves, from `top` down. */
function sea(top, height, props) {
    const lines = [];
    for (let row = 0; row * 42 < height; row++) {
        for (let col = -9; col <= 9; col++) {
            for (const r of [56, 37, 18]) lines.push(arc(col * 120 + (row % 2) * 60, top - 62 - row * 42, r));
        }
    }
    return [
        node('sea', 'rect', { variant: 'shape', y: top - height / 2, width: 1920, height, stroke: [], ...props }),
        strokes('waves', 'line', lines, { stroke: { weight: 2, fill: 'secondary/60' }, ...props }),
    ];
}

const sky = node('sky', 'rect', { y: 430, width: 1920, height: 220, fill: { type: 'linear-gradient', colors: ['primary', 'primary/0'], start: { x: 0, y: 1 }, end: { x: 0, y: -1 } } });

/** A cloud band: rounded slips laid over each other, as a print cuts them. */
const cloud = (id, x, y, w, props) => [
    node(`${id}-a`, 'rect', { variant: 'panel', x, y, width: w, height: 46, cornerRadius: 23, ...props }),
    node(`${id}-b`, 'rect', { variant: 'panel', x: x + w * 0.24, y: y - 42, width: w * 0.62, height: 46, cornerRadius: 23, ...props }),
];

const bowl = node('bowl', 'lathe3d', {
    variant: 'solid', segments: 128, fill: 'moss', y: -0.7, faces: 'both',
    points: [[0, 0.1], [0.42, 0.1], [0.46, 0], [0.56, 0], [0.56, 0.16], [0.95, 0.4], [1.25, 0.85], [1.36, 1.35], [1.28, 1.35], [1.14, 0.9], [0.86, 0.5], [0.5, 0.3], [0, 0.24]].map(([x, y]) => ({ x, y })),
});

export const object = held([
    sky, ...sea(-330, 210),
    node('sun', 'ellipse', { variant: 'highlight', x: 430, y: 110, width: 560, height: 560 }),
    ...cloud('cloud', 690, 250, 420), ...cloud('low', 110, 30, 380),
    stage('bench', { x: 430, y: -190, width: 1000, height: 640, orbit: 90, elevation: 14, zoom: 6.2 }, [bowl]),
    text('title', 'title', -840, 130, 720, 'The bowl is mostly air'),
]);

export const place = held([
    sky, ...sea(150, 690),
    node('islands', 'geoBorder', { variant: 'shape', x: 420, y: -60, width: 1000, height: 1000, iso: ['JP'], detail: 0.6 }),
    ...cloud('cloud', 240, 320, 400),
    node('slip', 'rect', { variant: 'panel', x: -560, y: 140, width: 600, height: 420 }),
    text('title', 'heading', -810, 235, 500, 'Four islands, one long coast'),
    text('note', 'body', -810, 40, 500, 'No town in Japan is far from the sea.'),
]);

export const data = held([
    sky,
    text('title', 'title', -840, 270, 1500, 'Summer in Tokyo'),
    text('note', 'body', -840, 165, 1300, 'Mean temperature of the month, in degrees Celsius.'),
    bars('months', [['January', 5.4], ['April', 14.3], ['July', 25.7], ['October', 18]], 2, { x: 0, y: -210, width: 1680, height: 560 }),
]);

const slip = (id, x, y, name, props, [dx, dy] = [0, 130]) => [
    node(id, 'ellipse', { variant: 'shape', x, y, width: 200, height: 200, ...props }), label(`${id}-name`, x + dx, y + dy, name),
];

export const diagram = held([
    sky,
    text('title', 'title', -840, 120, 700, 'Rain comes back'),
    path('ring', 'line', Array.from({ length: 61 }, (_, i) => [380 + 380 * Math.cos((i / 60) * 2 * Math.PI), -100 + 270 * Math.sin((i / 60) * 2 * Math.PI)]), { stroke: { weight: 4, fill: 'ink', dash: [18, 14] } }),
    ...slip('sun', 380, 170, 'Sun warms the sea', { variant: 'highlight' }),
    ...slip('vapour', 760, -100, 'Cloud gathers', { fill: 'secondary' }, [-200, 0]),
    ...slip('rain', 380, -370, 'Rain falls'), ...slip('river', 0, -100, 'Rivers run', { fill: 'moss' }, [180, 0]),
]);

const drift = { kind: 'inOut', args: 'sine' };

export const motion = moving(7, [
    sky, ...sea(-330, 210),
    node('sun', 'ellipse', { variant: 'highlight', x: 430, y: -160, width: 560, height: 560 }),
    ...cloud('cloud', 990, 250, 420), ...cloud('low', -90, 30, 380),
    stage('bench', { x: 430, y: -190, width: 1000, height: 640, orbit: 90, elevation: 14, zoom: 6.2 }, [bowl]),
    text('title', 'title', -840, 130, 720, 'The bowl is mostly air', { opacity: 0 }),
], [
    command('moveTo', 'sun', 0, 4, { x: 430, y: 110 }, drift),
    command('moveTo', 'cloud-a', 0, 7, { x: 690 }, drift), command('moveTo', 'cloud-b', 0, 7, { x: 790 }, drift),
    command('moveTo', 'low-a', 0, 7, { x: 110 }, drift), command('moveTo', 'low-b', 0, 7, { x: 201 }, drift),
    command('orbitTo', 'bench', 0, 7, { orbit: 90, elevation: 20, zoom: 6.2 }, drift),
    command('fadeTo', 'title', 2.4, 1.2, { opacity: 1 }, drift),
]);

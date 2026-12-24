import { bars, command, held, label, moving, node, stage, strokes, text } from '../plates.mjs';

const box = (inset) => [[-960 + inset, 540 - inset], [960 - inset, 540 - inset], [960 - inset, -540 + inset], [-960 + inset, -540 + inset], [-960 + inset, 540 - inset]];

const border = (props) => [
    strokes('rule-outer', 'frame', [box(34)], props),
    strokes('rule-inner', 'hairline', [box(50)], props),
];

/** Guilloche: nine waves round one ring, each turned a ninth further. */
function rosette(id, x, y, radius, props, waves = 9) {
    const at = (px, py) => `${+(px / (2 * radius)).toFixed(3)} ${+(py / (2 * radius)).toFixed(3)}`;
    const wave = (turn) => {
        // The points steer the curve and it passes through the middles between them, so the swing is a little over 0.115.
        const points = Array.from({ length: 98 }, (_, i) => {
            const t = (2 * Math.PI * i) / 98;
            const r = radius * (1 + 0.135 * Math.sin(14 * t + turn));
            return [r * Math.cos(t), r * Math.sin(t)];
        });
        const middle = (i) => [0, 1].map((k) => (points[i % 98][k] + points[(i + 1) % 98][k]) / 2);
        return `M ${at(...middle(97))} ${points.map((p, i) => `Q ${at(...p)} ${at(...middle(i))}`).join(' ')} Z`;
    };
    const data = Array.from({ length: waves }, (_, i) => wave((i * 2 * Math.PI) / waves)).join(' ');
    return node(id, 'path', { variant: 'ornament', x, y, width: 2 * radius, height: 2 * radius, data, ...props });
}

const pawn = node('pawn', 'lathe3d', {
    variant: 'solid', segments: 128, fill: 'accent', y: -1.1,
    points: [[0, 0], [0.95, 0], [0.98, 0.18], [0.82, 0.3], [0.72, 0.42], [0.44, 0.62], [0.33, 1.05], [0.3, 1.4], [0.52, 1.5], [0.52, 1.6], [0.3, 1.7],
        ...Array.from({ length: 13 }, (_, i) => { const a = -0.95 + (i / 12) * (Math.PI / 2 + 0.95); return [0.5 * Math.cos(a), 2.12 + 0.5 * Math.sin(a)]; })].map(([x, y]) => ({ x: Math.max(x, 0), y })),
});

export const object = held([
    ...border(),
    rosette('rosette', 440, 20, 400),
    stage('bench', { x: 440, y: 0, width: 900, height: 900, orbit: 90, elevation: 12, zoom: 6.4 }, [pawn]),
    text('title', 'title', -840, 190, 760, 'The pawn moves first'),
    text('note', 'body', -840, -60, 600, 'It is the only piece that may never step back.'),
]);

export const place = held([
    ...border(),
    rosette('rosette', 420, 0, 432),
    stage('bench', { x: 420, y: 0, width: 960, height: 960, orbit: 90, elevation: 0, zoom: 4.7 }, [
        node('globe', 'geoGlobe3d', { variant: 'solid', longitude: -4, latitude: 34, highlight: ['PT'], detail: 0.6 }),
    ]),
    text('title', 'title', -840, 190, 700, 'A small coast, a wide sea'),
    text('note', 'body', -840, -140, 560, 'Portuguese ships reached Brazil, India and Japan inside fifty years.'),
]);

export const data = held([
    ...border(),
    text('title', 'title', -840, 360, 1600, 'Gold is slow to melt'),
    text('note', 'body', -840, 250, 1200, 'Melting point, in degrees Celsius.'),
    bars('melting', [['Tin', 232], ['Lead', 327], ['Silver', 962], ['Gold', 1064]], 3, { x: 0, y: -145, width: 1640, height: 620 }),
]);

const medal = (id, x, name, props) => [
    rosette(`${id}-ring`, x, -50, 190, {}, 6),
    node(id, 'ellipse', { variant: 'shape', x, y: -50, width: 270, height: 270, ...props }),
    label(`${id}-name`, x, -310, name),
];

export const diagram = held([
    ...border(),
    text('title', 'title', -840, 360, 1600, 'What a coin is worth'),
    strokes('join', 'frame', [[[-340, -50], [-260, -50]], [[260, -50], [340, -50]]]),
    ...medal('metal', -600, 'Its metal'), ...medal('mark', 0, 'Its mint'), ...medal('trust', 600, 'Your trust', { variant: 'highlight' }),
]);

const slow = { kind: 'inOut', args: 'sine' };

export const motion = moving(7, [
    ...border({ end: 0 }),
    rosette('rosette', 440, 20, 400, { end: 0 }),
    stage('bench', { x: 440, y: 0, width: 900, height: 900, orbit: 90, elevation: 30, zoom: 7.4, opacity: 0 }, [pawn]),
    text('title', 'title', -840, 190, 760, 'The pawn moves first', { opacity: 0 }),
    text('note', 'body', -840, -60, 600, 'It is the only piece that may never step back.', { opacity: 0 }),
], [
    command('progressTo', 'rule-outer', 0, 1.4, { end: 1 }, slow),
    command('progressTo', 'rule-inner', 0.2, 1.4, { end: 1 }, slow),
    command('progressTo', 'rosette', 0.8, 2, { end: 1 }, slow),
    command('fadeTo', 'bench', 1.6, 1, { opacity: 1 }, slow),
    command('orbitTo', 'bench', 1.6, 5, { orbit: 90, elevation: 12, zoom: 6.4 }, slow),
    command('fadeTo', 'title', 2.6, 1, { opacity: 1 }, slow),
    command('fadeTo', 'note', 3, 1, { opacity: 1 }, slow),
]);

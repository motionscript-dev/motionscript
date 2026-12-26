import { arrow, bars, command, disc, heading, held, label, moving, node, points, rect, solid, stage, wordsIn } from '../plates.mjs';

const say = wordsIn({ size: 140, line: 0.96, note: 36 });

const TOP = 526;
const FLAGS = 8;

/** One flag of the banner: a scalloped sheet, and what is cut out of it. */
const flag = (i) => {
    const wide = 1920 / FLAGS - 26;
    const tall = 150;
    const x = -960 + (1920 / FLAGS) * (i + 0.5);
    const y = TOP - tall / 2;
    const n = (v) => +v.toFixed(4);
    const hole = (cx, cy, r) => ` M ${n(cx - r / wide)} ${n(cy)} a ${n(r / wide)} ${n(r / tall)} 0 1 0 ${n((2 * r) / wide)} 0 a ${n(r / wide)} ${n(r / tall)} 0 1 0 ${n((-2 * r) / wide)} 0 Z`;
    const diamond = (cx, cy, rx, ry) => ` M ${n(cx)} ${n(cy - ry / tall)} L ${n(cx + rx / wide)} ${n(cy)} L ${n(cx)} ${n(cy + ry / tall)} L ${n(cx - rx / wide)} ${n(cy)} Z`;
    const scallops = Array.from({ length: 7 }, (_, k) => ` A ${n(0.5 / 7)} 0.14 0 0 1 ${n(0.5 - (k + 1) / 7)} 0.36`).join('');
    const petals = [0, 60, 120, 180, 240, 300].map((a) => diamond((Math.cos((a * Math.PI) / 180) * 40) / wide, -0.06 + (Math.sin((a * Math.PI) / 180) * 40) / tall, 9, 9)).join('');
    const sides = [-78, 78].map((dx) => diamond(dx / wide, -0.06, 11, 26) + hole(dx / wide, -0.36, 5) + hole(dx / wide, 0.24, 5)).join('');
    return node(`flag-${i}`, 'canvas2d', { x, y, width: wide, height: tall, fill: [] }, [
        node(`flag-${i}-sheet`, 'path', { variant: 'paper', width: wide, height: tall, data: `M -0.5 -0.5 L 0.5 -0.5 L 0.5 0.36${scallops} Z`, fill: ['primary', 'secondary', 'cobalt', 'clay'][i % 4] }),
        node(`flag-${i}-holes`, 'path', { variant: 'paper', width: wide, height: tall, data: `M -0.5 -0.5 L -0.5 -0.5${hole(0, -0.06, 17)}${petals}${sides} M 0.5 0.5 L 0.5 0.5`, fill: 'background' }),
    ]);
};
const banner = () => [...Array.from({ length: FLAGS }, (_, i) => flag(i)), rect('string', 'paper', 0, TOP, 1920, 5, { fill: 'ink' })];

const tiles = () => [rect('tiles', 'tile', 0, -486, 1944, 108), rect('tiles-top', 'paper', 0, -428, 1920, 10, { fill: 'cobalt' })];

const wall = (props) => rect('wall', 'shape', 480, 0, 960, 1080, { fill: 'primary', ...props });
const patio = { x: 480, y: 0, width: 960, height: 1080, orbit: 74, elevation: 20, distance: 11.4, target: { x: 0, y: -0.35, z: 0 } };
/** The jar's outline, `[distance from its axis, height]`: a smooth curve through the belly, neck and lip, then the inside. */
const JAR = (() => {
    const through = [[0.4, 0], [0.62, 0.17], [0.79, 0.52], [0.77, 0.9], [0.55, 1.2], [0.37, 1.38], [0.36, 1.52], [0.48, 1.66]];
    const at = (i) => through[Math.max(0, Math.min(through.length - 1, i))];
    const curve = through.slice(1).flatMap((_, i) => [1, 2, 3, 4, 5, 6].map((k) => {
        const t = k / 6;
        return [0, 1].map((a) => {
            const [p, q, r, s] = [at(i - 1)[a], at(i)[a], at(i + 1)[a], at(i + 2)[a]];
            return +(0.5 * (2 * q + (r - p) * t + (2 * p - 5 * q + 4 * r - s) * t * t + (3 * q - p - 3 * r + s) * t * t * t)).toFixed(4);
        });
    }));
    return [[0, 0], through[0], ...curve, [0.42, 1.68], [0.3, 1.5], [0, 1.5]];
})();
const house = () => [
    solid('floor', 'box3d', { variant: 'floor', width: 24, height: 0.5, depth: 14, y: -2.2, z: 4.4 }),
    ...[0, 1, 2, 3].map((i) => solid(`step-${i}`, 'box3d', { fill: 'accent', width: 0.66, height: +(0.55 * (i + 1)).toFixed(2), depth: 1.5, x: +(-2 + i * 0.66).toFixed(2), y: +(-1.95 + 0.275 * (i + 1)).toFixed(3), z: -1 })),
    solid('tower', 'box3d', { fill: 'cobalt', width: 1.7, height: 3.7, depth: 1.5, x: 1.3, y: -0.1, z: -1 }),
    solid('jar', 'lathe3d', { fill: 'secondary', segments: 128, x: 1.15, y: -1.95, z: 1.1, points: points(JAR) }),
    solid('ball', 'sphere3d', { fill: 'clay', radius: 0.42, x: -0.75, y: -1.53, z: 1.3, segments: 96 }),
];
const PATIO_WORDS = ['Paint the\nwall, catch\nthe sun', 'Barragán built his houses\nout of colour and shadow.'];

export const object = held([wall(), stage('patio', patio, house()), ...say(...PATIO_WORDS)]);

export const place = held([
    wall({ y: 59, height: 962, fill: 'secondary' }),
    node('land', 'geoRegion', { variant: 'shape', x: 480, y: 64, width: 780, height: 700, iso: ['MX'], detail: 0.6, fill: 'accent' }),
    disc('mark-ring', 'paper', 558, -80, 56, { fill: 'stone' }), disc('mark', 'paper', 558, -80, 34),
    ...tiles(),
    ...say('Corn\nbegan here', 'Farmers in southern Mexico bred\nit from a wild grass 9,000 years ago.', { y: 59 }),
]);

export const data = held([
    ...banner(), ...heading('The Sun stands tallest', 'Height of each pyramid, in metres.', { y: 272, gap: 112 }),
    bars('pyramids', [['Palenque', 27], ['El Castillo', 30], ['The Moon', 43], ['The Sun', 65]], 3, { x: 0, y: -210, width: 1680, height: 580, colors: ['secondary', 'primary'] }),
]);

const plate = (id, x, fill, props) => disc(id, 'shape', x, -70, 310, { fill, ...props });
const KERNELS = [[-54, 62, 20], [30, 74, -14], [84, 6, 35], [-90, -14, -25], [-4, -4, 10], [54, -74, -30], [-40, -84, 24]];
const TOASTED = [[-46, 38, 40], [34, 52, 26], [52, -22, 44], [-22, -50, 32], [-66, -20, 20], [4, 4, 22]];

export const diagram = held([
    ...banner(), ...heading('Corn becomes a tortilla', null, { y: 262 }),
    plate('pot', -660, 'cobalt'),
    ...KERNELS.map(([x, y, rotation], i) => node(`kernel-${i}`, 'path', { variant: 'shape', x: -660 + x, y: -70 + y, width: 46, height: 58, rotation, fill: 'accent', data: 'M 0 0.5 C -0.3 0.5 -0.5 0.1 -0.5 -0.15 C -0.5 -0.4 -0.3 -0.5 0 -0.5 C 0.3 -0.5 0.5 -0.4 0.5 -0.15 C 0.5 0.1 0.3 0.5 0 0.5 Z' })),
    disc('slab', 'terrazzo', -220, -70, 310), rect('roller', 'stone', -220, -70, 250, 66, { rotation: 24 }),
    plate('press', 220, 'primary'), disc('dough', 'shape', 220, -70, 226, { fill: 'corn' }),
    plate('griddle', 660, 'ink'), disc('tortilla', 'shape', 660, -70, 226, { fill: 'corn' }),
    ...TOASTED.map(([x, y, across], i) => disc(`spot-${i}`, 'paper', 660 + x, -70 + y, across, { fill: 'toast' })),
    ...[-440, 0, 440].map((x, i) => arrow(`next-${i}`, [x - 34, -70], [x + 34, -70])),
    ...[[-660, 'Soak in lime'], [-220, 'Grind on stone'], [220, 'Press it flat'], [660, 'Toast']].map(([x, name], i) => label(`step-${i + 1}`, x, -280, name)),
    ...tiles(),
]);

const out = { kind: 'out', args: 'cubic' };
const slow = { kind: 'inOut', args: 'sine' };

// The sun of the theme's `stage` is its second light: only that turns, so every shadow in the scene sweeps with it.
// Format 4 is the one in which a light may be written about without a note on the older scale of strengths.
export const motion = { ...moving(7, [
    wall({ x: 1440 }),
    stage('patio', { ...patio, x: 1440 }, house()),
    ...say(...PATIO_WORDS).map((n) => ({ ...n, props: { ...n.props, x: n.props.x + 160, opacity: 0 } })),
], [
    command('lightTo', 'patio', 0, 0, { light: 1, orbit: 96, elevation: 24 }, slow),
    command('moveTo', 'wall', 0.1, 0.9, { x: 480 }, out),
    command('moveTo', 'patio', 0.1, 0.9, { x: 480 }, out),
    command('lightTo', 'patio', 0.6, 5.6, { light: 1, orbit: 142, elevation: 46 }, slow),
    ...[['title', -410], ['note', -480]].flatMap(([id, x], i) => [command('moveTo', id, 0.8 + i * 0.2, 0.9, { x }, out), command('fadeTo', id, 0.8 + i * 0.2, 0.4, { opacity: 1 }, slow)]),
]), formatVersion: 4 };

import { bars, command, disc, heading, held, label, lowered, moving, node, points, rect, rise, solid, stage, wordsIn } from '../plates.mjs';

const say = wordsIn({ size: 132, line: 1, note: 38 });

const ground = () => rect('ground', 'ground', 0, 0, 1920, 1080);

const LEG = [[0.55, -0.55], [0.95, -1.05], [1.4, -1.32], [1.85, -1.25], [2.1, -0.92]];
/** All of it one group, so it can hop. */
const octopus = (props) => solid('octopus', 'group3d', { ...props }, [
    solid('head', 'sphere3d', { radius: 1.25, scaleY: 1.12, y: 0.55, segments: 96 }),
    ...Array.from({ length: 8 }, (_, i) => {
        const [c, s] = [Math.cos((i / 8) * 2 * Math.PI + 0.39), Math.sin((i / 8) * 2 * Math.PI + 0.39)];
        const n = (v) => +v.toFixed(3);
        return [
            solid(`leg-${i}`, 'tube3d', { radius: 0.27, segments: 64, capped: true, points: points(LEG.map(([r, y]) => [n(r * c), y, n(r * s)])) }),
            solid(`tip-${i}`, 'sphere3d', { radius: 0.27, segments: 48, x: n(2.1 * c), y: -0.92, z: n(2.1 * s) }),
        ];
    }).flat(),
    ...[-0.42, 0.42].flatMap((x, i) => [
        solid(`eye-${i}`, 'sphere3d', { variant: 'patch', radius: 0.27, x, y: 0.5, z: 1.1, segments: 48 }),
        solid(`pupil-${i}`, 'sphere3d', { variant: 'patch', fill: 'ink', radius: 0.14, x: x * 0.98, y: 0.5, z: 1.29, segments: 48 }),
    ]),
    solid('hat', 'lathe3d', { variant: 'corduroy', segments: 96, y: 1.62, points: points([[0.95, 0], [0.92, 0.2], [0.72, 0.5], [0.4, 0.68], [0, 0.74]]) }),
    solid('pompom', 'sphere3d', { fill: 'accent', radius: 0.24, y: 2.45, segments: 48 }),
]);
const shelf = { x: 420, y: -10, width: 1080, height: 1060, orbit: 90, elevation: 16, distance: 10.4, target: { x: 0, y: 0.35, z: 0 } };
const hearts = () => say('An octopus\nhas three\nhearts', 'Two for the gills,\none for everything else.');

export const object = held([ground(), stage('shelf', shelf, [octopus()]), ...hearts()]);

/** A ring of bumps in one outline. */
const FLEECE = (() => {
    const at = Array.from({ length: 10 }, (_, i) => [0.4 * Math.cos((i / 10) * 2 * Math.PI), 0.36 * Math.sin((i / 10) * 2 * Math.PI)].map((v) => +v.toFixed(4)).join(' '));
    return `M ${at[0]} ${at.map((_, i) => `A 0.135 0.155 0 0 1 ${at[(i + 1) % 10]}`).join(' ')} Z`;
})();
const sheep = (id, x, y, size) => [
    ...[-46, 40].map((dx, i) => node(`${id}-leg-${i}`, 'path', { variant: 'thread', x: x + dx * size, y: y - 80 * size, width: 20 * size, height: 72 * size, fill: 'ink', data: 'M -0.5 -0.5 L 0.5 -0.5 L 0.5 0.36 A 0.5 0.14 0 0 1 -0.5 0.36 Z' })),
    node(`${id}-wool`, 'path', { variant: 'patch', x, y, width: 226 * size, height: 176 * size, data: FLEECE }),
    node(`${id}-head`, 'ellipse', { variant: 'patch', x: x - 98 * size, y: y + 26 * size, width: 72 * size, height: 88 * size, rotation: -14, fill: 'ink' }),
    disc(`${id}-eye`, 'thread', x - 106 * size, y + 40 * size, 13 * size),
];

export const place = held([
    ground(),
    node('land', 'geoRegion', { variant: 'shape', x: 440, y: 0, width: 900, height: 940, iso: ['NZ'], detail: 0.25, fill: 'mint' }),
    ...sheep('south', 344, -222, 0.66), ...sheep('north', 612, 118, 0.6),
    ...say('More sheep\nthan people', 'New Zealand has nearly\nfive for every person.'),
]);

export const data = held([
    ground(), ...heading('A sweater takes a while', 'Typical hours, by hand.'),
    bars('hours', [['Hat', 8], ['Mittens', 12], ['Scarf', 20], ['Sweater', 60]], 3, { x: 0, y: -165, width: 1680, height: 630 }),
]);

const seam = (id, x) => rect(id, 'stitch', x, -50, 436, 436);

export const diagram = held([
    ground(), ...heading('From sheep to sweater'),
    rect('shear', 'patch', -600, -50, 480, 480, { fill: 'mint' }), seam('shear-seam', -600), ...sheep('sheep', -585, -40, 1.42),
    rect('spin', 'corduroy', 0, -50, 480, 480), seam('spin-seam', 0), disc('spool', 'highlight', 0, -50, 270),
    rect('knit', 'shape', 600, -50, 480, 480), seam('knit-seam', 600),
    node('heart', 'path', { variant: 'highlight', x: 600, y: -56, width: 270, height: 248, data: 'M 0 0.5 C -0.75 0.02 -0.5 -0.5 -0.22 -0.5 C -0.08 -0.5 0 -0.38 0 -0.28 C 0 -0.38 0.08 -0.5 0.22 -0.5 C 0.5 -0.5 0.75 0.02 0 0.5 Z' }),
    label('step-1', -600, -350, 'Shear it'), label('step-2', 0, -350, 'Spin it'), label('step-3', 600, -350, 'Knit it'),
]);

const up = { kind: 'out', args: 'quad' };
const down = { kind: 'in', args: 'quad' };
const give = { kind: 'out', args: { type: 'back', overshoot: 2 } };
const words = lowered(hearts());

/** One landing: squashed as it touches, then back past its own height. */
const land = (at, much) => [
    command('scaleTo', 'octopus', at, 0.1, { scaleX: 1 + much * 0.7, scaleY: 1 - much, scaleZ: 1 + much * 0.7 }, up),
    command('scaleTo', 'octopus', at + 0.1, 0.4, { scaleX: 1, scaleY: 1, scaleZ: 1 }, give),
];

export const motion = moving(6, [ground(), stage('shelf', { ...shelf, orbit: 108, distance: 11.4 }, [octopus({ x: -0.6, y: 6 })]), ...words.nodes], [
    command('moveTo', 'octopus', 0.1, 0.55, { x: -0.6, y: 0 }, down), ...land(0.65, 0.18),
    command('moveTo', 'octopus', 1.15, 0.3, { x: -0.3, y: 0.6 }, up), command('moveTo', 'octopus', 1.45, 0.28, { x: 0, y: 0 }, down), ...land(1.73, 0.1),
    command('orbitTo', 'shelf', 0.2, 5.8, { orbit: 90, elevation: 16, distance: 10.4 }, { kind: 'inOut', args: 'sine' }),
    ...rise(words.ids, 2, { kind: 'out', args: { type: 'back', overshoot: 1.6 } }),
]);

import { bars, command, heading, held, lowered, moving, node, points, rect, rise, solid, stage, strokes, text, wordsIn } from '../plates.mjs';

const say = wordsIn({ size: 124, line: 1, note: 36 });

const pool = (x, y, radius, fill, percent) => ({ type: 'radial-gradient', colors: [`${fill}/${percent}`, `${fill}/0`], center: { x: +(x / 960).toFixed(3), y: +(y / 540).toFixed(3) }, radius });

/** The veil, with two faint pools of light round a point. */
const dark = (x, y) => [rect('ground', 'veil', 0, 0, 1920, 1080), rect('haze', 'haze', 0, 0, 1920, 1080, { fill: [pool(x, y, 900, 'primary', 15), pool(x + 120, y - 120, 620, 'violet', 13)] })];

const RING = 1.62;
const COILS = 16;
const n = (v) => +v.toFixed(3);
const coil = (i, props) => {
    const a = (i / COILS) * 2 * Math.PI + 0.12;
    return solid(`coil-${i}`, 'torus3d', { fill: i % 2 ? 'primary' : 'violet', radius: 0.72, thickness: 0.062, segments: 96, x: n(RING * Math.cos(a)), z: n(RING * Math.sin(a)), rotationY: n((-a * 180) / Math.PI), ...props });
};
/** A field line: five turns round the plasma for one round the ring. */
const field = (i, props) => solid(`field-${i}`, 'tube3d', { fill: 'secondary', radius: 0.016, segments: 300, points: points(Array.from({ length: 61 }, (_, k) => {
    const round = (k / 60) * 2 * Math.PI;
    const turn = 5 * round + (i * Math.PI) / 2;
    const r = RING + 0.5 * Math.cos(turn);
    return [n(r * Math.cos(round)), n(0.5 * Math.sin(turn)), n(r * Math.sin(round))];
})), ...props });
const plasma = (props) => solid('plasma', 'torus3d', { fill: 'accent', radius: RING, thickness: 0.3, segments: 220, rotationX: 90, ...props });
const reactor = { variant: 'bloom', x: 440, y: 0, width: 1080, height: 1080, orbit: 90, elevation: 34, distance: 10.4 };
const ring = () => say('Plasma held\nin a ring', 'Magnets keep it from\never touching the wall.', { width: 700 });

const all = (count, make) => Array.from({ length: count }, (_, i) => make(i));

export const object = held([...dark(440, 0), stage('reactor', reactor, [plasma(), ...all(4, field), ...all(COILS, coil)]), ...ring()]);

export const place = held([
    ...dark(440, 0),
    node('globe', 'geoGlobe', { variant: 'solid', x: 440, y: 0, width: 840, height: 840, longitude: -20, latitude: 14, detail: 0.5, highlight: ['BR'] }),
    ...say('Halfway round\nin a blink', '67 milliseconds at the speed of\nlight. Real cables take longer.'),
]);

export const data = held([
    ...dark(300, -200), ...heading('An octave is a doubling', 'Pitch of each A, in hertz.'),
    bars('pitch', [['A2', 110], ['A3', 220], ['A4', 440], ['A5', 880]], 3, { x: 0, y: -165, width: 1640, height: 630 }),
]);

/** A drawn line with its own light: the same path three times, the wider two blurred. */
const wave = (id, shape, fill, variant, glow) => {
    const line = all(420, (i) => [-840 + (i / 419) * 1680, -110 + 170 * shape((i / 419) * Math.PI * 6)]);
    const layer = (name, style, weight, props) => strokes(name, style, [line], { stroke: { weight, fill, cap: 'round', join: 'round' }, ...props });
    return [layer(`${id}-far`, 'halo-wide', 26, { opacity: 0.42 * glow }), layer(`${id}-near`, 'halo', 9, { opacity: 0.6 * glow }), layer(id, variant, variant === 'trace' ? 6 : 4)];
};
/** The first `count` odd harmonics of a square wave. */
const square = (count) => (t) => all(count, (k) => Math.sin((2 * k + 1) * t) / (2 * k + 1)).reduce((a, b) => a + b, 0);
const key = (id, x, fill, words) => [strokes(`${id}-key`, 'trace', [[[x, -430], [x + 60, -430]]], { stroke: { weight: 6, fill, cap: 'round' } }), text(`${id}-name`, 'label', x + 84, -430, 260, words)];

export const diagram = held([
    ...dark(0, -160), ...heading('Add waves, get a square'),
    ...wave('one', square(1), 'primary', 'line', 0.5), ...wave('two', square(2), 'violet', 'line', 0.5), ...wave('nine', square(9), 'accent', 'trace', 1),
    ...key('one', -590, 'primary', 'One wave'), ...key('two', -160, 'violet', 'Two'), ...key('nine', 230, 'accent', 'Nine'),
]);

const slow = { kind: 'inOut', args: 'sine' };
const out = { kind: 'out', args: 'cubic' };
const small = { scaleX: 0.001, scaleY: 0.001, scaleZ: 0.001 };
const words = lowered(ring());

export const motion = moving(7, [
    ...dark(440, 0),
    stage('reactor', { ...reactor, orbit: 62, elevation: 52, distance: 11.4 }, [plasma({ opacity: 0 }), ...all(4, (i) => field(i, { opacity: 0 })), ...all(COILS, (i) => coil(i, small))]),
    ...words.nodes,
], [
    command('orbitTo', 'reactor', 0, 7, { orbit: 90, elevation: 34, distance: 10.4 }, slow),
    ...all(COILS, (i) => command('scaleTo', `coil-${i}`, n(0.2 + i * 0.08), 0.9, { scaleX: 1, scaleY: 1, scaleZ: 1 }, out)),
    ...all(4, (i) => command('materialTo', `field-${i}`, n(2 + i * 0.15), 0.9, { opacity: 1 }, slow)),
    command('materialTo', 'plasma', 2.9, 1.2, { opacity: 1 }, slow),
    ...rise(words.ids, 3, out, { seconds: 1.1, apart: 0.25 }),
]);

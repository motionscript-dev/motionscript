import { bars, command, disc, heading, held, label, lowered, moving, node, points, rect, rise, solid, stage, wordsIn } from '../plates.mjs';

const say = wordsIn({ size: 124, line: 1, note: 36 });

const room = () => rect('room', 'room', 0, 0, 1920, 1080);

/** A turned part of the lens, `[distance from its axis, height]`, tipped so the glass faces out. */
const turned = (id, fill, outline, props) => solid(id, 'lathe3d', { segments: 160, fill, rotationX: 58, rotationZ: -26, points: points(outline.map(([r, y]) => [+r.toFixed(3), +(y - 1.05).toFixed(3)])), ...props });
/** Nine ridges to hold it by. */
const grip = Array.from({ length: 9 }, (_, i) => {
    const [y, tall] = [0.45 + (i * 0.8) / 9, 0.8 / 9];
    return [[1.4, y], [1.4, y + tall * 0.55], [1.35, y + tall * 0.62], [1.35, y + tall * 0.95]];
}).flat();
const lens = () => [
    turned('barrel', 'secondary', [[0, 0], [1.2, 0], [1.24, 0.05], [1.24, 0.35], [1.36, 0.42], ...grip, [1.36, 1.28], [1.36, 1.42], [0, 1.42]]),
    turned('neck', 'secondary', [[1, 1.42], [1.33, 1.42], [1.33, 1.58], [1, 1.58]]),
    turned('ring', 'accent', [[1.48, 1.77], [1.535, 1.77], [1.55, 1.785], [1.55, 1.835], [1.535, 1.85], [1.48, 1.85]]),
    turned('bezel', 'dim', [[1, 1.58], [1.42, 1.58], [1.5, 1.66], [1.52, 2.06], [1.46, 2.12], [1.36, 2.12], [1.2, 1.92], [1.16, 1.92], [1.12, 1.9], [1.06, 1.8], [0.9, 1.8]]),
    turned('front', 'soot', Array.from({ length: 25 }, (_, i) => [1.72 * Math.sin((1 - i / 24) * 0.62), 0.36 + 1.72 * Math.cos((1 - i / 24) * 0.62)]), { variant: 'glass' }),
];

export const object = held([
    room(), stage('bench', { x: 440, y: 0, width: 1060, height: 1080, orbit: 90, elevation: 6, distance: 9.9 }, lens()),
    ...say('A lens\nbends light', 'Glass slows light down,\nand that turns it.'),
]);

export const place = held([
    room(), node('globe', 'geoGlobe', { variant: 'solid', x: 440, y: 0, width: 840, height: 840, longitude: 10, latitude: 22, detail: 0.5 }),
    ...say('Half the planet\nis in the dark', 'Night covers half of Earth\nat any moment.', { width: 880 }),
]);

export const data = held([
    room(), ...heading('Steel carries sound best', 'Speed of sound, in metres per second.'),
    bars('speed', [['Air', 343], ['Water', 1482], ['Oak', 3850], ['Steel', 5960]], 3, { x: 0, y: -175, width: 1680, height: 610 }),
]);

const FAR = 'M -0.5 0.5 L -0.5 0.12 L -0.3 -0.22 L -0.16 -0.02 L 0.06 -0.5 L 0.3 0.02 L 0.4 -0.12 L 0.5 0.06 L 0.5 0.5 Z';
const NEAR = 'M -0.5 0.5 L -0.5 -0.3 L -0.28 0 L -0.08 -0.5 L 0.18 0.1 L 0.36 -0.2 L 0.5 -0.02 L 0.5 0.5 Z';

/** A print of two hills under a sun, 350 by 430 at `size` 1, developed so far. */
const print = (id, x, y, { size = 1, developed = 1, sun = 'print' } = {}) => {
    const [wide, tall] = [306 * size, 386 * size];
    return [
        rect(`${id}-paper`, 'print', x, y, 350 * size, 430 * size),
        // One group, so it develops as one picture.
        node(`${id}-image`, 'canvas2d', { x, y, width: wide, height: tall, fill: 'ash', opacity: developed }, [
            disc(`${id}-sun`, 'exposure', 58 * size, 86 * size, 88 * size, { fill: sun }),
            node(`${id}-far`, 'path', { variant: 'exposure', y: -73 * size, width: wide, height: 240 * size, data: FAR }),
            node(`${id}-near`, 'path', { variant: 'exposure', y: -128 * size, width: wide, height: 130 * size, data: NEAR, fill: 'soot' }),
        ]),
    ];
};

export const diagram = held([
    room(), ...heading('How a print appears'),
    ...print('exposed', -660, -30, { developed: 0 }), ...print('developed', -220, -30, { developed: 0.34 }), ...print('stopped', 220, -30), ...print('fixed', 660, -30, { sun: 'accent' }),
    ...['Expose', 'Develop', 'Stop', 'Fix'].map((name, i) => label(`step-${i + 1}`, -660 + i * 440, -300, name)),
]);

const slow = { kind: 'inOut', args: 'sine' };
const words = lowered(say('A print comes\nup slowly', 'The picture was there\nall along.'), 24);

export const motion = moving(7, [
    room(),
    node('sheet', 'canvas2d', { x: 460, y: -20, width: 800, height: 960, fill: [], rotation: -3, opacity: 0 }, print('print', 0, 0, { size: 2, developed: 0 })),
    ...words.nodes,
], [
    command('fadeTo', 'sheet', 0.1, 0.9, { opacity: 1 }, slow),
    command('moveTo', 'sheet', 0.1, 6.9, { x: 440, y: 0 }, slow),
    command('rotateTo', 'sheet', 0.1, 6.9, { rotation: 0 }, slow),
    command('fadeTo', 'print-image', 1.2, 3, { opacity: 1 }, slow),
    ...rise(words.ids, 1.6, { kind: 'out', args: 'cubic' }, { seconds: 1.1, apart: 0.3 }),
    command('fillTo', 'print-sun', 4.4, 1, { fill: 'accent' }, slow),
]);

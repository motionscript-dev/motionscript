import { arrow, bars, command, disc, heading, held, label, lowered, moving, node, rect, rise, solid, stage, wordsIn } from '../plates.mjs';

const say = wordsIn({ size: 116, line: 1.04, note: 34 });

const sky = () => rect('sky', 'sky', 0, 0, 1920, 1080);

const leaf = (id, x, y, width, height, rotation, props) => node(id, 'path', { variant: 'shape', x, y, width, height, rotation, fill: 'leaf', data: 'M 0 -0.5 C 0.62 -0.2 0.55 0.25 0 0.5 C -0.55 0.25 -0.62 -0.2 0 -0.5 Z', ...props });

const cloud = (id, x, y, size, opacity = 1) => node(id, 'canvas2d', { x, y, width: 520 * size, height: 260 * size, fill: [], opacity },
    [[-140, -40, 180], [-40, 0, 240], [90, -20, 200], [180, -56, 130]].map(([cx, cy, across], i) =>
        disc(`${id}-${i}`, 'cloud', cx * size, cy * size, across * size, { fill: { type: 'radial-gradient', colors: ['white/90', 'white/0'], radius: across * size * 0.5 } })));

const orange = (props) => solid('orange', 'sphere3d', { fill: 'primary', radius: 1.35, x: -0.35, y: 0.1, segments: 128, ...props });
const lemon = (props) => solid('lemon', 'sphere3d', { fill: 'accent', radius: 0.72, x: 0.62, y: -0.52, z: 1, scaleX: 1.22, rotationZ: 18, segments: 128, ...props });
const cherry = (props) => solid('cherry', 'sphere3d', { fill: 'blush', radius: 0.42, x: -1.05, y: -1, z: 1.4, segments: 96, ...props });

const bowl = { x: 400, y: -20, width: 1060, height: 1080, orbit: 90, elevation: 10, distance: 8.9 };
const fruit = () => say('Fruit is\nmostly water', 'An orange is about 87 percent,\nand still holds its shape.');

export const object = held([
    sky(), cloud('cloud-a', -600, -376, 1.2, 0.8), cloud('cloud-b', 640, 376, 1.2, 0.8),
    leaf('leaf-a', 478, 338, 100, 250, 62), leaf('leaf-b', 268, 346, 84, 200, -58),
    stage('bench', bowl, [orange(), lemon(), cherry()]),
    ...fruit(),
]);

export const place = held([
    sky(), cloud('cloud-a', 640, -376, 1.2, 0.8), cloud('cloud-b', -600, -380, 1.2, 0.7),
    node('globe', 'geoGlobe', { variant: 'solid', x: 440, y: 0, width: 840, height: 840, longitude: -165, latitude: 5, detail: 0.5 }),
    ...say('One ocean, a\nthird of Earth', 'The Pacific covers more than all\nthe land put together.'),
]);

export const data = held([
    sky(), ...heading('Kiwis beat oranges', 'Vitamin C, in milligrams per 100 grams.'),
    bars('vitamin', [['Apple', 5], ['Lemon', 53], ['Orange', 53], ['Kiwi', 93]], 3, { x: 0, y: -165, width: 1680, height: 630, colors: ['primary', 'leaf'] }),
]);

const blossom = (id, x, y, size) => [
    ...[0, 1, 2, 3, 4].map((i) => leaf(`${id}-petal-${i}`, x + 82 * size * Math.sin(i * 1.2566), y + 82 * size * Math.cos(i * 1.2566), 142 * size, 176 * size, i * 72, { fill: 'blush' })),
    disc(`${id}-eye`, 'highlight', x, y, 84 * size),
];

export const diagram = held([
    sky(), cloud('cloud-a', -730, -432, 0.8, 0.8), cloud('cloud-b', 330, -432, 0.8, 0.7),
    ...heading('From blossom to fruit'),
    ...blossom('flower', -600, -40, 1.12), arrow('sets', [-370, -40], [-200, -40]),
    leaf('green-leaf', 44, 98, 54, 130, 48), disc('green', 'shape', 0, -40, 220, { fill: 'leaf' }), arrow('ripens', [180, -40], [350, -40]),
    leaf('ripe-leaf-a', 678, 178, 88, 214, 52), leaf('ripe-leaf-b', 540, 176, 70, 160, -56), disc('ripe', 'shape', 600, -40, 340),
    label('step-1', -600, -300, 'Bees visit'), label('step-2', 0, -300, 'It sets'), label('step-3', 600, -300, 'It ripens'),
]);

const settle = { kind: 'out', args: { type: 'back', overshoot: 1.2 } };
const drift = { kind: 'linear' };
const words = lowered(fruit());

export const motion = moving(6, [
    sky(), cloud('cloud-a', -640, -376, 1.2, 0.8), cloud('cloud-b', 560, 376, 1.2, 0.8),
    stage('bench', { ...bowl, elevation: 16 }, [orange({ y: 5.4 }), lemon({ y: 5.4, rotationZ: -30 }), cherry({ y: 5.4 })]),
    leaf('leaf-a', 478, 338, 100, 250, 62, { scale: 0.001 }), leaf('leaf-b', 268, 346, 84, 200, -58, { scale: 0.001 }),
    ...words.nodes,
], [
    command('moveTo', 'cloud-a', 0, 6, { x: -560 }, drift),
    command('moveTo', 'cloud-b', 0, 6, { x: 640 }, drift),
    command('moveTo', 'orange', 0.2, 1, { y: 0.1 }, settle),
    command('moveTo', 'lemon', 0.5, 1, { y: -0.52 }, { kind: 'out', args: 'cubic' }),
    command('rotateTo', 'lemon', 0.5, 1.2, { rotationZ: 18 }, settle),
    command('moveTo', 'cherry', 0.75, 0.9, { y: -1 }, settle),
    command('scaleTo', 'leaf-a', 1.1, 0.6, { scale: 1 }, settle),
    command('scaleTo', 'leaf-b', 1.25, 0.6, { scale: 1 }, settle),
    command('orbitTo', 'bench', 0, 6, { orbit: 90, elevation: 10, distance: 8.9 }, { kind: 'inOut', args: 'sine' }),
    ...rise(words.ids, 1.6, { kind: 'out', args: 'cubic' }),
]);

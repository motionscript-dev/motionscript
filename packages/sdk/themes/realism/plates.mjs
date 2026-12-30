import { Solid } from '../../dist/v1.js';
import { command, heading, held, label, lowered, moving, points, rise, solid, stage, wordsIn } from '../plates.mjs';

/** Lights are written on the scale of format 4, where 1 is a well lit white card. */
const lit = (project) => ({ ...project, formatVersion: 4 });
/** The same on a dark page, which text on a dark stage is read against. */
const dark = ({ tracks: [{ clip, ...track }], ...project }) =>
    lit({ ...project, tracks: [{ ...track, clip: { ...clip, nodes: clip.nodes.map((root) => ({ ...root, props: { ...root.props, fill: 'night' } })) } }] });

const say = wordsIn({ size: 112, line: 1.02, note: 36 });
const rad = Math.PI / 180;
/** Across the picture to the right, for a camera at `orbit`: a target moved the other way puts the subject there. */
const beside = (orbit, by, y) => [+(-by * Math.sin(orbit * rad)).toFixed(3), y, +(by * Math.cos(orbit * rad)).toFixed(3)];

/** Where a point of the stage is in the frame, so a flat label can stand under it. */
const seen = ({ orbit, elevation, distance, lens, target }) => ([x, y, z]) => {
    const [o, e] = [orbit * rad, elevation * rad];
    const back = [Math.cos(e) * Math.cos(o), Math.sin(e), Math.cos(e) * Math.sin(o)];
    const right = [Math.sin(o), 0, -Math.cos(o)];
    const up = [-Math.sin(e) * Math.cos(o), Math.cos(e), -Math.sin(e) * Math.sin(o)];
    const from = [x - target[0], y - target[1], z - target[2]];
    const dot = (v) => v[0] * from[0] + v[1] * from[1] + v[2] * from[2];
    const scale = (1920 * lens) / 36 / (distance - dot(back));
    return [Math.round(dot(right) * scale), Math.round(dot(up) * scale)];
};

/** A smooth profile through `[radius, height]` knots, for a lathe. */
const turned = (knots, steps = 10) => knots.slice(0, -1).flatMap((b, i) => {
    const [a, c, d] = [knots[i - 1] ?? b, knots[i + 1], knots[i + 2] ?? knots[i + 1]];
    return Array.from({ length: steps }, (_, s) => {
        const t = s / steps;
        return [0, 1].map((k) => +(0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t ** 3)).toFixed(4));
    });
}).concat([knots.at(-1)]);
const lathe = (id, variant, outline, props) => solid(id, 'lathe3d', { variant, segments: 160, points: points(outline), ...props });

const vase = [[0.215, 0.06], [0.3, 0.2], [0.345, 0.4], [0.31, 0.6], [0.19, 0.77], [0.125, 0.87], [0.135, 0.95], [0.175, 1]];
const inside = vase.map(([r, y]) => [r - 0.022, y]).reverse();

export const object = lit(held([
    stage('studio', { target: beside(66, 0.62, 0.5), orbit: 66, elevation: 9, distance: 7 }, [
        lathe('vase', 'ceramic', [...turned(vase), [0.17, 1.008], [0.16, 1.008], ...turned(inside), [0, 0.09]]),
        // The potter wiped the glaze off its foot, so it would not stick to the kiln.
        lathe('foot', 'concrete', [[0, 0.004], [0.17, 0.004], [0.18, 0], [0.196, 0], [0.203, 0.008], [0.217, 0.062], [0, 0.062]], { fill: { noise: 'fbm', scale: 60, octaves: 3, colors: ['#8F5F43', '#B98562'] } }),
        solid('ball', 'sphere3d', { variant: 'brass', radius: 0.105, x: 0.47, y: 0.105, z: 0.24, segments: [96, 64] }),
    ]),
    ...say('Glaze is\na coat of glass', 'It melts onto the clay in the kiln\nand sets hard as it cools.'),
]));

/** A sarsen in metres: worn corners, a surface that is nowhere flat, lichen on top and damp at the foot. */
const sarsen = (id, [width, height, depth], [x, y, z], turn, seed) => solid(id, 'box3d', {
    variant: 'stone', width, height, depth, cornerRadius: 0.16, segments: [40, 80, 24], x, y: y + height / 2, z, rotationY: turn, rotationZ: (seed % 3) - 1,
    fill: { noise: 'fbm', scale: 3.2, octaves: 8, seed, colors: ['#6A655A', '#A8A193'] }, roughness: 0.95,
    material: {
        maps: { normal: { noise: 'ridged', scale: 2.4, octaves: 7, seed }, height: { noise: 'fbm', scale: 0.42, octaves: 5, seed } },
        relief: { normal: 0.045, height: 0.5 },
        layers: [
            { where: 'top', strength: 0.6, changes: [{ slot: 'color', color: '#8F8B62', amount: 0.7 }] },
            { name: 'Lichen', pattern: 'noise', scale: 1.6, strength: 0.35, changes: [{ slot: 'color', color: '#C9C3AC' }] },
            { where: 'bottom', strength: 0.6, changes: [{ slot: 'color', color: '#3E3B2C', amount: 0.7 }] },
        ],
    },
});
/** Two uprights and their lintel, turned about the middle of the circle. */
const trilithon = (name, angle, radius, seed) => {
    const [c, s] = [Math.cos(angle * rad), Math.sin(angle * rad)];
    const at = (across, y) => [+(radius * c - across * s).toFixed(2), y, +(radius * s + across * c).toFixed(2)];
    const turn = 90 - angle;
    return [
        sarsen(`${name}-left`, [2.1, 4.6, 1.15], at(1.7, -0.3), turn, seed),
        sarsen(`${name}-right`, [2, 4.6, 1.1], at(-1.7, -0.3), turn, seed + 1),
        sarsen(`${name}-lintel`, [5.2, 1, 1.1], at(0, 4.16), turn, seed + 2),
    ];
};
const blade = (tall, lean, turn) => Solid.cone({ radius: 0.014, height: tall, segments: 3 }).move([0, tall / 2, 0]).rotate([lean, turn, 0]);
const tuft = Solid.group([[0.24, 8, 0], [0.3, 22, 50], [0.2, 38, 95], [0.27, 16, 150], [0.22, 44, 200], [0.29, 28, 250], [0.18, 52, 310]].map((b) => blade(...b)));

export const place = lit(held([
    stage('plain', { variant: 'dusk', target: [-5, 3.1, 0], orbit: 78, elevation: 2, distance: 31 }, [
        solid('ground', 'box3d', { variant: 'earth', width: 260, height: 1, depth: 260, y: -0.5, shadow: { cast: false } }),
        solid('grass', 'scatter3d', {
            on: Solid.box({ width: 80, height: 0.02, depth: 80 }), part: 'top', things: { geometry: tuft, fill: '#FFFFFF', roughness: 0.8, material: { subsurface: { color: '#D8F06A', radius: 0.002 } } },
            count: 190000, mask: { circle: [0, 0], radius: 34, soft: 12 }, colors: ['#75783A', '#8C8745', '#A39A58'], colorVariation: 0.3, size: [0.45, 1.05], tilt: 14, seed: 4,
        }),
        ...trilithon('near', 60, 7, 3), ...trilithon('middle', 118, 7.4, 11), ...trilithon('far', -80, 7, 23),
        sarsen('fallen', [3.6, 1.1, 1.3], [0.6, -0.35, 8.6], 24, 31),
    ]),
    ...say('Raised around\n2500 BC', 'The sarsens of Stonehenge\nweigh about 25 tonnes each.', { y: 290 }),
]));

/** One kilogram of each: `[name, edge in centimetres, style, props]`. */
const KILOGRAMS = [
    ['Beeswax', 10.1, 'wax', { fill: { noise: 'fbm', scale: 4, octaves: 5, colors: ['#B98A3C', '#D9B266'] } }], ['Concrete', 7.5, 'concrete'], ['Steel', 5, 'steel'],
    ['Gold', 3.7, 'brass', { fill: '#E2B04C' }],
];
const row = { target: [0, 0.62, 0], orbit: 90, elevation: 11, distance: 11, lens: 85 };
const cubes = KILOGRAMS.reduce(({ list, x }, [name, cm, variant, props], i) => {
    const edge = +(cm / 11).toFixed(3);
    return { list: [...list, { name, cm, variant, props, edge, x: +(x + edge / 2).toFixed(3), turn: [24, -18, 30, -26][i] }], x: x + edge + 0.44 };
}, { list: [], x: -1.93 }).list;

export const data = lit(held([
    stage('studio', { ...row, fStop: 5.6, environment: { type: 'studio', intensity: 1 } }, cubes.map(({ name, variant, props, edge, x, turn }) =>
        solid(name.toLowerCase(), 'box3d', { variant, width: edge, height: edge, depth: edge, cornerRadius: 0.018, segments: 4, x, y: edge / 2, rotationY: turn, ...props }))),
    ...heading('One kilogram of each', 'The denser the material, the smaller the cube.'),
    ...cubes.map(({ name, cm, x }) => label(`${name.toLowerCase()}-size`, seen(row)([x, 0, 0])[0], -410, `${name}\n${cm} cm`, { textAlign: 'center', fill: 'ink' })),
]));

const BALLS = 9;
const around = Array.from({ length: BALLS }, (_, i) => [0.35 * Math.cos((i * 2 * Math.PI) / BALLS), 0.35 * Math.sin((i * 2 * Math.PI) / BALLS)].map((v) => +v.toFixed(4)));
/** Half a groove for the balls to run in, cut into the side of a ring at `r`; `out` is which way the ring's metal lies. */
const groove = (r, out) => Array.from({ length: 13 }, (_, i) => {
    const a = (-60 + i * 10) * rad;
    return [+(r + out * (0.067 * Math.cos(a) - 0.0335)).toFixed(4), +(0.067 * Math.sin(a)).toFixed(4)];
});
const ring = (bore, rim) => [[bore + 0.008, -0.12], [rim - 0.008, -0.12], [rim, -0.112]];
const outerRing = [...ring(0.385, 0.5), [0.5, 0.112], [0.492, 0.12], [0.393, 0.12], [0.385, 0.112], ...groove(0.385, 1).reverse(), [0.385, -0.112], [0.393, -0.12]];
const innerRing = [...ring(0.2, 0.315), ...groove(0.315, -1), [0.315, 0.112], [0.307, 0.12], [0.208, 0.12], [0.2, 0.112], [0.2, -0.112], [0.208, -0.12]];
const cage = around.reduce((band, [x, z]) => band.subtract(Solid.sphere({ radius: 0.071 }).move([x, 0, z])),
    Solid.lathe({ points: [[0.334, -0.085], [0.366, -0.085], [0.366, 0.085], [0.334, 0.085], [0.334, -0.085]], segments: 128 }));
const apart = { target: [0, 0.84, 0], orbit: 58, elevation: 10, distance: 11.2, lens: 85 };
/** Each part, and how far along the axis it was pulled. */
const PARTS = [['Outer ring', -1.62], ['Balls', -0.56], ['Cage', 0.5], ['Inner ring', 1.5]];
const onAxis = (at) => ({ x: at, y: 0.72, rotationZ: 90 });

export const diagram = lit(held([
    stage('studio', { ...apart, fStop: 8, environment: { type: 'studio', intensity: 1 } }, [
        lathe('outer-race', 'steel', outerRing, onAxis(PARTS[0][1])),
        ...around.map(([a, b], i) => solid(`ball-${i + 1}`, 'sphere3d', { variant: 'chrome', radius: 0.065, x: PARTS[1][1], y: 0.72 + a, z: b })),
        solid('cage-band', 'mesh3d', { variant: 'brass', geometry: cage, ...onAxis(PARTS[2][1]) }),
        lathe('inner-race', 'steel', innerRing, onAxis(PARTS[3][1])),
    ]),
    ...heading('Inside a ball bearing', 'The balls roll in two grooves, and the cage keeps them apart.'),
    ...PARTS.map(([name, at]) => label(name.toLowerCase().replace(' ', '-'), seen(apart)([at, 0, 0])[0], -440, name, { fill: 'ink' })),
]));

const slow = { kind: 'inOut', args: 'sine' };
const WICK = 0.79;
const candle = [[0, 0], [0.185, 0], [0.198, 0.012], [0.2, 0.05], [0.198, 0.7], [0.19, 0.722], [0.172, 0.73], [0.15, 0.722], [0.11, 0.7], [0.05, 0.69], [0, 0.688]];
const flame = turned([[0.001, 0], [0.024, 0.03], [0.03, 0.065], [0.019, 0.125], [0.006, 0.18], [0.001, 0.21]], 8);
const words = lowered(say('Wax lets\nlight through', 'It goes in, spreads,\nand comes out as a glow.', { props: { fill: 'light' } }), 20);

export const motion = dark(moving(7, [
    stage('dark', {
        variant: 'night', target: beside(72, 0.62, 0.5), orbit: 72, elevation: 9, distance: 7.4, focus: [0, 0.6, 0.15],
        lights: [
            { type: 'lamp', intensity: 0, position: [0, WICK + 0.07, 0], temperature: 2100, size: 0.04 },
            { type: 'softBox', intensity: 0.07, position: [-3, 2.2, 1.5], target: [0, 0.5, 0], width: 1.6, height: 2.4, temperature: 9000 },
        ],
    }, [
        lathe('dish', 'brass', [[0, 0.02], [0.3, 0.02], [0.36, 0.05], [0.372, 0.052], [0.372, 0.042], [0.31, 0.004], [0.3, 0], [0, 0]]),
        lathe('candle', 'wax', candle, { y: 0.021 }),
        solid('table', 'box3d', { variant: 'concrete', width: 300, height: 0.2, depth: 300, y: -0.101, fill: { noise: 'fbm', scale: 3, octaves: 6, colors: ['#3E3A36', '#57514B'] } }),
        solid('wick', 'tube3d', { variant: 'plastic', radius: 0.006, points: points([[0, 0.7, 0], [0.002, 0.76, 0], [0.012, 0.8, 0]]) }),
        lathe('flame', 'none', flame, { x: 0.008, y: WICK, scaleX: 0.01, scaleY: 0.01, scaleZ: 0.01, fill: '#FFC987', emission: '#FF9A3C', emissionStrength: 1.9 }),
    ]),
    ...words.nodes,
], [
    command('orbitTo', 'dark', 0, 7, { orbit: 62, elevation: 10, distance: 6.5 }, slow),
    command('scaleTo', 'flame', 0.7, 0.5, { scaleX: 1, scaleY: 1, scaleZ: 1 }, { kind: 'out', args: 'cubic' }),
    command('lightTo', 'dark', 0.7, 1.4, { light: 0, intensity: 0.5 }, { kind: 'out', args: 'sine' }),
    ...[0.43, 0.52, 0.45, 0.5].map((intensity, i) => command('lightTo', 'dark', 2.4 + i * 1.1, 0.9, { light: 0, intensity }, slow)),
    ...rise(words.ids, 2, { kind: 'out', args: 'cubic' }, { seconds: 1.1, apart: 0.3 }),
]));

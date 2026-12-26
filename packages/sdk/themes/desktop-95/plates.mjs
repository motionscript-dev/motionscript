import { bars, command, held, label, moving, node, rect, solid, stage, text, wordsIn } from '../plates.mjs';

const say = wordsIn({ size: 150, line: 0.86, note: 34 });

/** The `#` cells of a map as one path of square pixels, `size` across. */
const pixels = (id, x, y, size, map, fill) => {
    const [tall, wide] = [map.length, map[0].length];
    let d = 'M -0.5 -0.5 L -0.5 -0.5';
    map.forEach((row, j) => {
        for (const run of row.matchAll(/#+/g)) {
            const [from, to] = [run.index, run.index + run[0].length].map((i) => +(i / wide - 0.5).toFixed(4));
            const [top, foot] = [j, j + 1].map((i) => +(i / tall - 0.5).toFixed(4));
            d += ` M ${from} ${top} H ${to} V ${foot} H ${from} Z`;
        }
    });
    // Two bare moves hold the box to the whole map.
    return node(id, 'path', { variant: 'pixels', x, y, width: wide * size, height: tall * size, data: `${d} M 0.5 0.5 L 0.5 0.5`, fill });
};

/** A picture in square pixels: each letter of the map is a colour. */
const sprite = (id, x, y, size, map, inks) => {
    const wide = Math.max(...map.map((row) => row.length));
    return Object.entries(inks).map(([letter, fill]) =>
        pixels(`${id}-${letter}`, x, y, size, map.map((row) => row.padEnd(wide, '.').replace(/./g, (c) => (c === letter ? '#' : '.'))), fill));
};

const CLOSE = ['##...##', '.##.##.', '..###..', '..###..', '.##.##.', '##...##'];
const GROW = ['########', '########', '#......#', '#......#', '#......#', '########'];
const SHRINK = ['......', '......', '......', '......', '######', '######'];
const FOLDER = [
    '.kkkkk', 'kwwwwwk', 'kwyyyyykkkkkkkk', 'kyyyyyyyyyyyyydk', 'kwwwwwwwwwwwwwdk',
    'kwyyyyyyyyyyyydk', 'kwyyyyyyyyyyyydk', 'kwyyyyyyyyyyyydk', 'kwyyyyyyyyyyyydk', 'kwyyyyyyyyyyyydk', 'kwyyyyyyyyyyyydk',
    'kwdddddddddddddk', '.kkkkkkkkkkkkkkk',
];
const FOLDER_INKS = { w: 'cream', y: 'yellow', d: 'ochre', k: 'dark' };
const PAGE = [
    'kkkkkkkkk', 'kwwwwwwkgk', 'kwwwwwwkggk', 'kwwwwwwkkkkk', 'kwwwwwwwwwwk', 'kwbbbbbbbbwk', 'kwwwwwwwwwwk',
    'kwbbbbbbbbwk', 'kwwwwwwwwwwk', 'kwbbbbbbbbwk', 'kwwwwwwwwwwk', 'kwbbbbbwwwwk', 'kwwwwwwwwwwk', 'kkkkkkkkkkkk',
];
const PAGE_INKS = { w: 'white', g: 'secondary', b: 'primary', k: 'dark' };

/** A window with its blue bar, three buttons and, unless `well` is false, a sunken field. */
const pane = (id, x, y, w, h, title, inside = [], { well = true } = {}) => {
    const top = y + h / 2 - 38;
    const right = x + w / 2 - 38;
    return [
        rect(id, 'window', x, y, w, h),
        rect(`${id}-bar`, 'title-bar', x, top, w - 24, 50),
        text(`${id}-title`, 'label', x - w / 2 + 26, top, 600, title, { fill: 'white', fontWeight: 700 }),
        ...[['close', CLOSE, 0], ['grow', GROW, 46], ['shrink', SHRINK, 88]].flatMap(([name, map, in_]) => [
            rect(`${id}-${name}`, 'button', right - in_, top, 40, 38), pixels(`${id}-${name}-mark`, right - in_, top, 2.6, map, 'ink'),
        ]),
        ...(well ? [rect(`${id}-well`, 'well', x, y - 28, w - 24, h - 82)] : []),
        ...inside,
    ];
};

const icon = (id, x, y, map, inks, name) => [...sprite(id, x, y, 5, map, inks), label(`${id}-name`, x, y - 62, name, { fill: 'white' })];
const icons = () => [...icon('projects', -800, 430, FOLDER, FOLDER_INKS, 'Projects'), ...icon('notes', -800, 260, PAGE, PAGE_INKS, 'Notes')];

/** The bar along the bottom, naming the window that is open. */
const taskbar = (open) => [
    rect('taskbar', 'window', 0, -508, 1928, 68),
    rect('menu', 'window', -872, -508, 150, 62), label('menu-name', -872, -508, 'Menu', { fill: 'ink', fontWeight: 700 }),
    rect('open', 'well', -620, -508, 320, 54), label('open-name', -620, -508, open, { fill: 'ink' }),
    rect('clock', 'well', 880, -508, 140, 54), label('clock-time', 880, -508, '4:07 PM', { fill: 'ink' }),
];

const PIPES = [
    ['red', 'accent', [[-3.1, 2.3, 0], [-3.1, -0.7, 0], [-1.1, -0.7, 0], [-1.1, -2.3, 0], [1, -2.3, 0]]],
    ['green', 'green', [[3.1, -2.3, 0], [3.1, 1.1, 0], [1.1, 1.1, 0], [1.1, -0.7, 0], [1.1, -0.7, -1.4]]],
    ['yellow', 'yellow', [[-1.9, 1.5, -1.3], [0, 1.5, -1.3], [0, 0.2, -1.3], [-2.1, 0.2, -1.3], [-2.1, -2.3, -1.3]]],
    ['blue', 'sky', [[3.1, 2.3, -0.4], [0.9, 2.3, -0.4], [0.9, 2.3, 1.1], [-1.7, 2.3, 1.1], [-1.7, 0.8, 1.1]]],
    ['grey', 'secondary', [[2.1, -2, 1.1], [2.1, -0.1, 1.1], [-0.2, -0.1, 1.1], [-0.2, 1.1, 1.1]]],
];

/** A pipe's joints and the lengths between them. */
const pipe = ([id, fill, stops]) => [
    ...stops.slice(1).map((to, i) => {
        const from = stops[i];
        const run = to.map((v, k) => v - from[k]);
        const [x, y, z] = to.map((v, k) => +((v + from[k]) / 2).toFixed(3));
        return solid(`${id}-${i}`, 'cylinder3d', { fill, radius: 0.2, height: +Math.hypot(...run).toFixed(3), segments: 40, x, y, z, rotationZ: run[0] ? 90 : 0, rotationX: run[2] ? 90 : 0 });
    }),
    ...stops.map(([x, y, z], i) => solid(`${id}-joint-${i}`, 'sphere3d', { fill, radius: 0.29, segments: 40, x, y, z })),
];

// The camera that sets the pipes evenly in a window of 912 by 774.
const lens = { width: 912, height: 774, orbit: 80, elevation: 9, distance: 11.01, target: { x: 0.139, y: -0.003, z: -0.024 } };
const PIPE_WORDS = ['It drew\npipes all\nnight', 'Nobody ever saw it finish.', { x: -700, y: 40, width: 640 }];

export const object = held([
    ...icons(),
    ...pane('window', 440, 40, 960, 880, 'Pipes', [rect('screen', 'screen', 440, 12, 920, 782), stage('bench', { x: 440, y: 12, ...lens }, PIPES.flatMap(pipe))]),
    ...say(...PIPE_WORDS), ...taskbar('Pipes'),
]);

export const place = held([
    ...icons(),
    ...pane('window', 440, 40, 960, 880, 'World Atlas', [node('globe', 'geoGlobe', { variant: 'solid', x: 440, y: 12, width: 720, height: 720, longitude: -90, latitude: 26, detail: 0.4 })]),
    ...say('The whole\nworld on\none disc', '650 megabytes felt like plenty.', { x: -700, y: 40, width: 640 }), ...taskbar('World Atlas'),
]);

export const data = held([
    text('title', 'title', -880, 430, 1780, 'Every version wanted more'),
    ...pane('window', 0, -62, 1800, 790, 'Memory needed, in megabytes', [bars('memory', [['1992', 4], ['1995', 8], ['1998', 24], ['2000', 64]], 3, { x: 0, y: -90, width: 1680, height: 630 })]),
    ...taskbar('Memory'),
]);

export const diagram = held([
    text('title', 'title', -880, 430, 1700, 'How a file gets copied'),
    ...pane('window', 0, -56, 1800, 784, 'Copying...', [
        ...sprite('from', -560, 90, 15, FOLDER, FOLDER_INKS), ...sprite('to', 560, 90, 15, FOLDER, FOLDER_INKS),
        ...[80, 136, 80].flatMap((y, i) => sprite(`page-${i}`, -220 + i * 220, y, 7, PAGE, PAGE_INKS)),
        label('step-1', -560, -56, 'Read a piece', { fill: 'ink' }), label('step-2', 0, -56, 'Check it', { fill: 'ink' }), label('step-3', 560, -56, 'Write it down', { fill: 'ink' }),
        rect('progress', 'well', 0, -180, 1560, 78),
        ...Array.from({ length: 22 }, (_, i) => rect(`block-${i}`, 'pixels', -744 + i * 48, -180, 38, 54, { fill: 'primary' })),
        text('left', 'label', -780, -330, 900, 'About 4 minutes left', { fill: 'ink' }),
        rect('cancel', 'window', 675, -330, 210, 62), label('cancel-name', 675, -330, 'Cancel', { fill: 'ink' }),
    ], { well: false }),
    ...taskbar('Copying'),
]);

const even = { kind: 'linear' };
const gone = 0.001;

/** A pipe laid from its first joint to its last: each length grows out of the joint before it. */
const lay = ([id, , stops], start, seconds) => stops.flatMap(([x, y, z], i) => {
    const at = start + i * seconds;
    const from = stops[i - 1];
    return [
        command('scaleTo', `${id}-joint-${i}`, at, 0, { scale: 1 }, even),
        ...(from ? [
            command('moveTo', `${id}-${i - 1}`, at - seconds, seconds, { x: +((x + from[0]) / 2).toFixed(3), y: +((y + from[1]) / 2).toFixed(3), z: +((z + from[2]) / 2).toFixed(3) }, even),
            { ...command('scaleTo', `${id}-${i - 1}`, at - seconds, 0, { scaleX: 1, scaleZ: 1 }, even), id: `${id}-${i - 1}-start` },
            command('scaleTo', `${id}-${i - 1}`, at - seconds, seconds, { scaleY: 1 }, even),
        ] : []),
    ];
});

const unlaid = (row) => pipe(row).map((n) => {
    const [, joint, i] = /-(joint-)?(\d+)$/.exec(n.id);
    if (joint) return { ...n, props: { ...n.props, scaleX: gone, scaleY: gone, scaleZ: gone } };
    const [x, y, z] = row[2][i];
    return { ...n, props: { ...n.props, x, y, z, scaleX: gone, scaleY: gone, scaleZ: gone } };
});

// The window is one group, so it can open: 960 by 880, drawn about its own centre.
export const motion = moving(6, [
    ...icons(),
    node('window', 'canvas2d', { x: 440, y: 40, width: 960, height: 880, fill: [], scale: gone }, pane('pane', 0, 0, 960, 880, 'Pipes', [
        rect('screen', 'screen', 0, -28, 920, 782), stage('bench', { x: 0, y: -28, ...lens }, PIPES.flatMap(unlaid)),
    ])),
    ...say(...PIPE_WORDS).map((n) => ({ ...n, props: { ...n.props, opacity: 0 } })), ...taskbar('Pipes'),
], [
    ...[0.3, 0.65, 1].map((scale, i) => command('scaleTo', 'window', 0.3 + i * 0.1, 0, { scale }, even)),
    command('fadeTo', 'title', 0.9, 0, { opacity: 1 }, even), command('fadeTo', 'note', 1.3, 0, { opacity: 1 }, even),
    ...PIPES.flatMap((row, i) => lay(row, 0.8 + i * 0.45, 0.6)),
]);

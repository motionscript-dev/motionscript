import { bars, command, disc, heading, held, label, lowered, moving, node, path, rect, rise, text, wordsIn } from '../plates.mjs';

const say = wordsIn({ size: 128, line: 1, note: 38 });

const wallpaper = () => rect('wallpaper', 'wallpaper', 0, 0, 1920, 1080);
const mark = (id, x, y, width, height, props) => rect(id, 'mark', x, y, width, height, props);
const dot = (id, x, y, across, props) => disc(id, 'mark', x, y, across, props);
const stroke = (id, x, y, line, weight, fill = 'white') => path(id, 'line', line.map(([a, b]) => [x + a, y + b]), { stroke: { weight, fill, cap: 'round', join: 'round' } });
const drawn = (id, x, y, width, height, data, props) => node(id, 'path', { variant: 'mark', x, y, width, height, data, ...props });

/** What is drawn on an icon, about its centre, at 80 across. */
const MARKS = {
    camera: (id) => [mark(`${id}-body`, 0, -2, 50, 34), mark(`${id}-top`, 0, 16, 20, 10), dot(`${id}-lens`, 0, -2, 21, { fill: 'graphite' })],
    notes: (id) => [13, 0, -13].map((y, i) => stroke(`${id}-${i}`, 0, 0, [[-19, y], [i === 2 ? 5 : 19, y]], 6)),
    voice: (id) => [14, 32, 45, 26, 18].map((tall, i) => stroke(`${id}-${i}`, 0, 0, [[(i - 2) * 10.4, -tall / 2 + 3], [(i - 2) * 10.4, tall / 2 - 3]], 6)),
    maps: (id) => [drawn(`${id}-pin`, 0, 0, 34, 46, 'M 0 0.5 C -0.1 0.28 -0.5 0.1 -0.5 -0.16 C -0.5 -0.38 -0.26 -0.5 0 -0.5 C 0.26 -0.5 0.5 -0.38 0.5 -0.16 C 0.5 0.1 0.1 0.28 0 0.5 Z'), dot(`${id}-hole`, 0, 7, 13, { fill: 'secondary' })],
    health: (id) => [drawn(`${id}-heart`, 0, -2, 43, 38, 'M 0 0.5 C -0.75 0.02 -0.5 -0.5 -0.22 -0.5 C -0.08 -0.5 0 -0.38 0 -0.28 C 0 -0.38 0.08 -0.5 0.22 -0.5 C 0.5 -0.5 0.75 0.02 0 0.5 Z')],
    weather: (id) => [dot(`${id}-sun`, 0, 0, 29), ...Array.from({ length: 8 }, (_, i) => {
        const [c, s] = [Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4)];
        return stroke(`${id}-ray-${i}`, 0, 0, [[22 * c, 22 * s], [27 * c, 27 * s]], 4);
    })],
    clock: (id) => [dot(`${id}-face`, 0, 0, 50), stroke(`${id}-hands`, 0, 0, [[0, 16], [0, 0], [11, -5]], 4, 'graphite')],
    video: (id) => [drawn(`${id}-play`, 3, 0, 32, 37, 'M -0.5 -0.5 L 0.5 0 L -0.5 0.5 Z', { stroke: { weight: 6, fill: 'white', join: 'round' } })],
    phone: (id) => [mark(`${id}-body`, 0, 0, 27, 46), stroke(`${id}-home`, 0, 0, [[-4, -17], [4, -17]], 2, 'secondary')],
    chat: (id) => [node(`${id}-bubble`, 'ellipse', { variant: 'mark', x: 0, y: 2, width: 48, height: 38 }), drawn(`${id}-tail`, -13, -16, 16, 14, 'M -0.4 0.5 L -0.1 -0.5 L 0.5 -0.3 Z')],
    search: (id) => [disc(`${id}-glass`, 'mark', -4, 4, 32, { fill: [], stroke: { weight: 6, fill: 'white' } }), stroke(`${id}-handle`, 0, 0, [[9, -9], [20, -20]], 6)],
    stats: (id) => [16, 27, 40].map((tall, i) => rect(`${id}-${i}`, 'pill', (i - 1) * 15, tall / 2 - 21, 10, tall)),
};
/** An icon as one group, so it can spring in. */
const icon = (name, x, y, fill, props) => node(name, 'canvas2d', { x, y, width: 80, height: 80, fill: [], ...props }, [rect(`${name}-tile`, 'icon', 0, 0, 80, 80, { fill }), ...MARKS[name](`${name}-mark`)]);

const APPS = [['camera', 'graphite'], ['notes', 'accent'], ['voice', 'pink'], ['maps', 'secondary'], ['health', 'pink'], ['weather', 'teal'], ['clock', 'accent'], ['video', 'violet']];
const DOCK = [['phone', 'secondary'], ['chat', 'primary'], ['search', 'graphite'], ['stats', 'violet']];
const left = { textAlign: 'left' };
const small = (id, x, y, words, fontSize, fill, props) => node(id, 'text', { variant: 'label', x, y, text: words, fontSize, fill, ...props });

/** A phone, 470 by 966, about its own centre: `props(name)` adds to each part that arrives by itself. */
const phone = (x, y, props = () => ({}), root) => node('phone-group', 'canvas2d', { x, y, width: 640, height: 1080, fill: [], ...root }, [
    rect('body', 'phone', 0, 0, 470, 966), rect('screen', 'screen', 0, 0, 442, 938),
    rect('island', 'pill', 0, 428, 118, 32, { fill: 'ink' }), small('time', -146, 428, '9:41', 25, 'white', { fontWeight: 700 }),
    rect('battery', 'mark', 150, 428, 42, 21, { fill: [], stroke: { weight: 2, fill: 'white/70', align: 'inside' } }), rect('charge', 'pill', 146, 428, 27, 12),
    node('sunny', 'canvas2d', { x: -102, y: 292, width: 190, height: 190, fill: [], ...props('sunny') }, [
        rect('sunny-tile', 'widget', 0, 0, 190, 190, { fill: 'primary' }), small('sunny-city', 0, 66, 'Lisbon', 24, 'white', { width: 142, ...left }), small('sunny-now', 0, 14, '18°', 62, 'white', { width: 142, ...left, fontWeight: 700, letterSpacing: -2 }),
        dot('sunny-sun', -55, -52, 34, { fill: 'accent' }), small('sunny-sky', 24, -53, 'Sunny', 22, 'white', { width: 90, ...left }),
    ]),
    node('day', 'canvas2d', { x: 102, y: 292, width: 190, height: 190, fill: [], ...props('day') }, [
        rect('day-tile', 'widget', 0, 0, 190, 190), small('day-name', 0, 66, 'Friday', 24, 'muted', { width: 142, ...left, fontWeight: 700 }), small('day-number', 0, 14, '25', 62, 'ink', { width: 142, ...left, fontWeight: 700, letterSpacing: -2 }),
        rect('day-bar', 'pill', -68, -53, 6, 34, { fill: 'secondary' }), small('day-lunch', 6, -53, 'Lunch, 1 PM', 20, 'muted', { width: 130, ...left }),
    ]),
    ...APPS.map(([name, fill], i) => icon(name, -153 + (i % 4) * 102, 128 - Math.floor(i / 4) * 106, fill, props(name))),
    node('steps', 'canvas2d', { x: 0, y: -126, width: 394, height: 148, fill: [], ...props('steps') }, [
        rect('steps-glass', 'glass', 0, 0, 394, 148, { fill: 'graphite/34' }), small('steps-name', 0, 34, 'Steps', 24, 'white', { width: 334, ...left }), small('steps-count', 0, 34, '8,214', 28, 'white', { width: 334, textAlign: 'right', fontWeight: 700 }),
        rect('steps-track', 'pill', 0, -26, 334, 20, { fill: 'white/30' }), rect('steps-done', 'pill', -30, -26, 274, 20),
    ]),
    dot('page-1', -12, -264, 10), dot('page-2', 12, -264, 10, { fill: 'white/45' }),
    rect('dock', 'glass', 0, -374, 410, 118, { fill: 'white/22' }), ...DOCK.map(([name, fill], i) => icon(name, -145 + i * 96.5, -374, fill, props(name))),
]);
const glance = () => say('Your day,\nat a glance', 'One look for the weather,\nlunch and your steps.');

export const object = held([wallpaper(), phone(450, 0), ...glance()]);

export const place = held([
    wallpaper(),
    disc('globe-shadow', 'shape', 440, -26, 760, { fill: 'primary' }),
    node('globe', 'geoGlobe', { variant: 'solid', x: 440, y: 0, width: 820, height: 820, longitude: 150, latitude: 24, detail: 0.5, highlight: ['JP'] }),
    rect('label', 'glass', 640, 250, 330, 128, { fill: 'white/72' }), icon('clock', 536, 250, 'accent'),
    text('city', 'label', 594, 274, 220, 'Tokyo', { fill: 'ink', fontWeight: 700 }), text('hour', 'label', 594, 232, 220, '7:41 AM', { fill: 'ink' }),
    ...say('It is already\ntomorrow', 'Tokyo runs 14 hours ahead\nof New York in winter.'),
]);

export const data = held([
    wallpaper(), ...heading('Saturday did the walking', 'Steps each day, in thousands.'), rect('card', 'card', 0, -140, 1720, 710),
    bars('steps', [['Mon', 6.2], ['Tue', 5.1], ['Wed', 7.4], ['Thu', 4.8], ['Fri', 8.2], ['Sat', 14.6], ['Sun', 6.9]], 5, { x: 0, y: -140, width: 1560, height: 600 }),
]);

const card = (id, x, fill, words, inside) => [rect(`${id}-glass`, 'glass', x, -60, 480, 540), rect(`${id}-tile`, 'tile', x, 0, 270, 270, { fill }), ...inside, label(`${id}-name`, x, -250, words, { fontSize: 36, fill: 'ink', fontWeight: 700 })];

export const diagram = held([
    wallpaper(), ...heading('What one tap does'),
    ...card('touch', -600, 'primary', 'Your finger lands', [dot('touch-far', -600, 0, 176, { fill: 'white/28' }), dot('touch-near', -600, 0, 120, { fill: 'white/45' }), dot('touch-mark', -600, 0, 66)]),
    ...card('unlock', 0, 'secondary', 'It knows it is you', [
        path('unlock-loop', 'bold-line', [[-39, -8], [-39, 34], [-28, 62], [0, 74], [28, 62], [39, 34], [39, -8]], {}, { curve: true }),
        rect('unlock-body', 'mark', 0, -34, 126, 96), path('unlock-tick', 'bold-line', [[-24, -34], [-6, -52], [24, -16]], { stroke: { weight: 15, fill: 'secondary', cap: 'round', join: 'round' } }),
    ]),
    ...card('open', 600, 'violet', 'The app opens', [
        rect('open-page', 'mark', 600, 0, 156, 156), rect('open-bar', 'mark', 600, 42, 116, 34, { fill: 'violet' }),
        rect('open-left', 'mark', 571, -26, 54, 74, { fill: 'violet/45' }), rect('open-right', 'mark', 631, -26, 54, 74, { fill: 'violet/45' }),
    ]),
]);

const spring = { kind: 'out', args: { type: 'back', overshoot: 1.6 } };
const ease = { kind: 'out', args: 'cubic' };
const words = lowered(glance());
const PARTS = ['sunny', 'day', ...APPS.map(([name]) => name), 'steps', ...DOCK.map(([name]) => name)];

export const motion = moving(6, [
    wallpaper(), phone(450, -1080, () => ({ scale: 0.001 })), ...words.nodes,
], [
    command('moveTo', 'phone-group', 0.1, 0.9, { x: 450, y: 0 }, ease),
    ...PARTS.map((id, i) => command('scaleTo', id, +(0.75 + i * 0.05).toFixed(2), 0.5, { scale: 1 }, spring)),
    ...rise(words.ids, 1, ease),
    // The bar fills from its left end, and the count follows it.
    command('layoutTo', 'steps-done', 1.9, 0, { width: 20 }, ease), command('moveTo', 'steps-done', 1.9, 0, { x: -157 }, ease),
    command('layoutTo', 'steps-done', 1.95, 1.6, { width: 274 }, ease), command('moveTo', 'steps-done', 1.95, 1.6, { x: -30 }, ease),
    command('pulse', 'health', 4, 0.6, { factor: 1.15 }, { kind: 'inOut', args: 'sine' }),
]);

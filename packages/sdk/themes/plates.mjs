// What the plates of every theme are written with. A plate is a whole project document, so it can be copied into a
// video.json as it is: 1920 by 1080, x and y from the centre, y up.

export const node = (id, type, props, children) => ({ id, type, props, ...(children && { children }) });

/** A text whose left edge is at `x`; its width wraps it. */
export const text = (id, variant, x, y, width, words, props) =>
    node(id, 'text', { variant, x: x + width / 2, y, width, text: words, textAlign: 'left', wrap: true, ...props });

export const label = (id, x, y, words, props) => node(id, 'text', { variant: 'label', x, y, text: words, ...props });

/** A path through points in the frame, as the unit box a path node takes. */
export function path(id, variant, points, props, { closed = false, curve = false } = {}) {
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const w = Math.max(x1 - x0, 1);
    const h = Math.max(y1 - y0, 1);
    const at = ([x, y]) => `${+((x - (x0 + x1) / 2) / w).toFixed(4)} ${+(-(y - (y0 + y1) / 2) / h).toFixed(4)}`;
    const data = curve ? smooth(points, at) : `M ${points.map(at).join(' L ')}`;
    return node(id, 'path', { variant, x: (x0 + x1) / 2, y: (y0 + y1) / 2, width: w, height: h, data: data + (closed ? ' Z' : ''), ...props });
}

function smooth(p, at) {
    let d = `M ${at(p[0])}`;
    for (let i = 0; i < p.length - 1; i++) {
        const [a, b, c, e] = [p[i - 1] ?? p[i], p[i], p[i + 1], p[i + 2] ?? p[i + 1]];
        d += ` C ${at([b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6])} ${at([c[0] - (e[0] - b[0]) / 6, c[1] - (e[1] - b[1]) / 6])} ${at(c)}`;
    }
    return d;
}

/** Several strokes in one full-frame path; `d` in frame pixels, y down from the top left. */
export function strokes(id, variant, lines, props) {
    const at = ([x, y]) => `${+(x / 1920).toFixed(4)} ${+(-y / 1080).toFixed(4)}`;
    // A line back to its start is closed, or its corner there is drawn as two loose ends.
    const data = lines.map((l) => (l.length > 3 && at(l[0]) === at(l[l.length - 1]) ? `M ${l.slice(0, -1).map(at).join(' L ')} Z` : `M ${l.map(at).join(' L ')}`)).join(' ');
    // Two bare moves hold the box to the whole frame, whatever the lines cover.
    return node(id, 'path', { variant, width: 1920, height: 1080, data: `M -0.5 -0.5 L -0.5 -0.5 ${data} M 0.5 0.5 L 0.5 0.5`, ...props });
}

export const arrow = (id, from, to, props) => {
    const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
    const wing = (turn) => [to[0] - 26 * Math.cos(angle + turn), to[1] - 26 * Math.sin(angle + turn)];
    return strokes(id, 'line', [[from, to], [wing(0.5), to, wing(-0.5)]], props);
};

export const stage = (id, props, children) => node(id, 'canvas3d', { variant: 'stage', width: 1920, height: 1080, ...props }, children);

export const command = (type, targetId, at, duration, args, easing) => ({ id: `${targetId ?? 'frame'}-${type}-${at}`, type, targetId, at, duration, easing, args });

const project = (duration, clip) => ({
    kind: 'project', formatVersion: 1, fps: 30, viewport: { width: 1920, height: 1080 },
    tracks: [{ id: 'scene', duration, clip }],
});

const frame = (children, props) => [node('', 'canvas2d', { fill: 'background', ...props }, children)];

/** A plate that holds still. */
export const held = (children) => project(4, { kind: 'still', nodes: frame(children) });

/** A plate that moves. */
export const moving = (duration, children, commands) => project(duration, { kind: 'composition', duration, nodes: frame(children), commands });

/** A bar chart of `rows`, `[name, value]`, with the row at `marked` in the accent: a second series, stacked on nothing. */
export function bars(id, rows, marked, { colors = ['primary', 'accent'], style, ...props } = {}) {
    return node(id, 'barChart', {
        variant: 'shape', categoryField: 'name', stack: 'stacked',
        data: rows.map(([name, value], i) => ({ name, rest: i === marked ? null : value, marked: i === marked ? value : null })),
        series: [{ field: 'rest', fill: colors[0] }, { field: 'marked', fill: colors[1] }],
        style: { legend: 'none', showYAxis: false, ...style }, ...props,
    });
}

export const rect = (id, variant, x, y, width, height, props) => node(id, 'rect', { variant, x, y, width, height, ...props });

export const disc = (id, variant, x, y, across, props) => node(id, 'ellipse', { variant, x, y, width: across, height: across, ...props });

export const solid = (id, type, props, children) => node(id, type, { variant: 'solid', ...props }, children);

/** `[x, y]` or `[x, y, z]` rows as the points a 3D form takes. */
export const points = (rows) => rows.map(([x, y, z]) => (z === undefined ? { x, y } : { x, y, z }));

/**
 * What sets a title and the note under it as one block, centred on `y`; both keep the lines they are written in.
 * `size` and `line` are the title's, `note` the size of the note.
 */
export const wordsIn = ({ size, line = 1, note: small }) => (title, note, { x = -840, y = 0, width = 860, gap = 44, props } = {}) => {
    const tall = title.split('\n').length * size * line;
    const short = note.split('\n').length * small * 1.4;
    const top = y + (tall + gap + short) / 2;
    return [text('title', 'title', x, top - tall / 2, width, title, props), text('note', 'body', x, top - tall - gap - short / 2, 720, note, props)];
};

/** A title across the top, and a note under it. */
export const heading = (title, note, { x = -840, y = 390, gap = 105 } = {}) => [
    text('title', 'title', x, y, 1700, title),
    ...(note ? [text('note', 'body', x, y - gap, 1200, note)] : []),
];

/** Words that come up into place, one after the other. */
export const rise = (ids, at, easing, { seconds = 0.8, apart = 0.15 } = {}) => ids.flatMap(([id, y], i) => [
    command('fadeTo', id, at + i * apart, seconds * 0.6, { opacity: 1 }, { kind: 'out', args: 'sine' }),
    command('moveTo', id, at + i * apart, seconds, { y }, easing),
]);

/** Nodes as they stand before {@link rise} brings them up, with what it needs to do so. */
export const lowered = (nodes, by = 40) => ({
    nodes: nodes.map((n) => ({ ...n, props: { ...n.props, y: n.props.y - by, opacity: 0 } })),
    ids: nodes.map((n) => [n.id, n.props.y]),
});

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

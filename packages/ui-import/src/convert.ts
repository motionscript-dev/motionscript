/**
 * Browser snapshots and the CSS motion between them, as engine layers and commands. Pure: the same states always give
 * the same result.
 */
import type { PageAnimation, PageElement, PageFrame, PageText } from './page.js';
import { unitPath } from './path.js';
import type { Easing, UiCommand, UiFont, UiNode } from './types.js';

export interface PageState {
    /** When the page came to be like this, in seconds. */
    at: number;
    root: PageElement;
    background: string;
    /** The motion the browser started to get here. */
    animations: PageAnimation[];
    scrolled?: boolean;
}

export interface ConvertOptions {
    width: number;
    height: number;
    scale: number;
    duration: number;
    prefix: string;
    fallbackFamily: string;
    /** Page image sources to the file each was saved as. */
    images: Map<string, string>;
}

interface Record_ {
    id: string;
    parent: string;
    type: UiNode['type'];
    props: Record<string, unknown>;
    /** The element this layer is part of; a text line or border belongs to its element. */
    owner: string;
    z: number;
}

const FRAME = 'frame';
const round = (v: number) => Math.round(v * 100) / 100;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const clear = (hex: string) => `${hex.slice(0, 7)}00`;
const NONE = {
    inside: { weight: 0, fill: '#00000000', align: 'inside' },
    outside: { weight: 0, fill: '#00000000', align: 'outside' },
};

/** `__Geist_Mono_a1b2c3`, `"Geist Variable"` and `Geist_Fallback` all name a family the engine can fetch. */
export const familyName = (css: string): string =>
    css
        .replace(/^__/, '')
        .replace(/_Fallback.*$/, '')
        .replace(/_[0-9a-f]{6}$/, '')
        .replace(/_/g, ' ')
        .replace(/\s+Variable$/i, '')
        .trim();

/** Families a browser draws from the machine, which there is no font file to give the engine for. */
const SYSTEM = new Set(['', '-apple-system', 'blinkmacsystemfont', 'system-ui', 'ui-sans-serif', 'ui-serif', 'ui-monospace', 'ui-rounded', 'sans-serif', 'serif', 'monospace', 'segoe ui', 'helvetica', 'helvetica neue', 'arial', 'times', 'times new roman', 'courier', 'courier new', 'menlo', 'monaco', 'consolas', 'sfmono-regular']);

function paint(el: PageElement, scale: number, images: Map<string, string>): unknown {
    const layers: unknown[] = [];
    if (el.gradient) {
        const { type, angle, stops } = el.gradient;
        const colors = stops.map((s) => s.color);
        const given = stops.map((s, i) => s.offset ?? (i === 0 ? 0 : i === stops.length - 1 ? 1 : undefined));
        for (let i = 1; i < given.length; i++) {
            if (given[i] !== undefined) continue;
            let j = i;
            while (given[j] === undefined) j++;
            for (let k = i; k < j; k++) given[k] = given[i - 1]! + ((given[j]! - given[i - 1]!) * (k - i + 1)) / (j - i + 1);
        }
        if (type === 'linear') {
            const rad = (angle * Math.PI) / 180;
            // CSS runs the line through the centre, long enough that the corners take the end colours.
            const half = (Math.abs(el.w * Math.sin(rad)) + Math.abs(el.h * Math.cos(rad))) / 2;
            const end = { x: round((Math.sin(rad) * half) / (el.w / 2 || 1)), y: round((Math.cos(rad) * half) / (el.h / 2 || 1)) };
            layers.push({ type: 'linear-gradient', colors, stops: given, start: { x: -end.x, y: -end.y }, end });
        } else if (type === 'radial') {
            layers.push({ type: 'radial-gradient', colors, stops: given, radius: round((Math.hypot(el.w, el.h) / 2) * scale) });
        } else {
            layers.push({ type: 'conic-gradient', colors, stops: given });
        }
    }
    const src = el.image && images.get(el.image.src);
    if (src) layers.unshift({ type: 'image', src, fit: el.image!.fit });
    if (!layers.length) return el.fill ?? undefined;
    // CSS paints the colour beneath the picture or gradient; layers paint first to last.
    return [...(el.fill ? [{ type: 'solid', color: el.fill }] : []), ...layers.reverse()];
}

/** One snapshot as flat layer records, back to front. */
function flatten(state: PageState, origin: { x: number; y: number }, o: ConvertOptions, fonts: Map<string, UiFont>): Map<string, Record_> {
    const S = o.scale;
    const out = new Map<string, Record_>();
    interface Box {
        x: number;
        y: number;
        w: number;
        h: number;
        /** Total rotation of this box and everything above it, clockwise in degrees. */
        turn: number;
    }
    const screen: Box = { x: origin.x, y: origin.y, w: o.width / S, h: o.height / S, turn: 0 };

    const place = (box: { x: number; y: number; w: number; h: number }, parent: Box) => {
        let dx = box.x + box.w / 2 - (parent.x + parent.w / 2);
        let dy = box.y + box.h / 2 - (parent.y + parent.h / 2);
        if (parent.turn) {
            const rad = (-parent.turn * Math.PI) / 180;
            [dx, dy] = [dx * Math.cos(rad) - dy * Math.sin(rad), dx * Math.sin(rad) + dy * Math.cos(rad)];
        }
        return { x: round(dx * S), y: round(-dy * S), width: round(box.w * S), height: round(box.h * S) };
    };
    const add = (record: Record_) => out.set(record.id, record);

    const text = (n: PageText, parent: string, pbox: Box, owner: string) => {
        if (!n.color) return;
        const family = SYSTEM.has(n.family.toLowerCase()) ? o.fallbackFamily : familyName(n.family);
        if (family !== o.fallbackFamily) {
            const font = fonts.get(family) ?? { family, weights: [], italic: false };
            if (!font.weights.includes(n.weight)) font.weights.push(n.weight);
            font.italic ||= n.italic;
            fonts.set(family, font);
        }
        add({
            id: n.id,
            parent,
            type: 'text',
            owner,
            z: 0,
            props: {
                // A little room, so the engine's own measuring never squeezes a line that fit in the browser.
                ...place({ x: n.x, y: n.y, w: n.w + 4, h: n.h }, pbox),
                text: n.text,
                fontFamily: family,
                fontSize: round(n.size * S),
                fontWeight: n.weight,
                ...(n.italic ? { fontStyle: 'italic' } : {}),
                ...(n.decoration ? { textDecoration: n.decoration } : {}),
                lineHeight: round(n.h / n.size),
                ...(n.spacing ? { letterSpacing: round(n.spacing * S) } : {}),
                textAlign: 'left',
                fill: n.color,
            },
        });
    };

    const visit = (n: PageElement, parent: string, pbox: Box) => {
        // The pointer floats over every portal, so it hangs off the frame itself.
        if (n.cursor) [parent, pbox] = [FRAME, screen];
        const box: Box = { x: n.x, y: n.y, w: n.w, h: n.h, turn: pbox.turn + n.rotation };
        const props: Record<string, unknown> = place(n, pbox);
        const fill = paint(n, S, o.images);
        if (fill !== undefined) props.fill = fill;
        const [tl, tr, br, bl] = n.radius.map((r) => round(r * S));
        if (tl || tr || br || bl) props.cornerRadius = tl === tr && tr === br && br === bl ? tl : { topLeft: tl, topRight: tr, bottomRight: br, bottomLeft: bl };
        if (n.rotation) props.rotation = round(n.rotation);
        if (n.opacity !== 1) {
            props.opacity = n.opacity;
            props.blend = 'normal';
        }
        if (n.clip) props.clip = true;
        if (n.blur) props.blur = round(n.blur * S);
        if (n.backdrop) props.effects = [{ type: 'blur', radius: round(n.backdrop * S), mode: 'backdrop' }];

        const [t, r, b, l] = n.borders;
        const uniform = n.borders.every((e) => e.w === t.w && e.color === t.color && e.dash === t.dash);
        const dash = (w: number) => ({ dash: [round(w * 3 * S), round(w * 3 * S)] });
        let border: unknown;
        let ring: unknown;
        if (uniform && t.w && t.color) border = { weight: round(t.w * S), fill: t.color, align: 'inside', ...(t.dash ? dash(t.w) : {}) };
        const shadows: unknown[] = [];
        for (const s of n.shadows) {
            // A ring (spread only) is an outside stroke, which also draws on a box with no fill.
            if (!s.x && !s.y && !s.blur && s.spread > 0 && !s.inset && !ring) ring = { weight: round(s.spread * S), fill: s.color, align: 'outside' };
            // CSS offsets point down; the engine's y points up.
            else shadows.push({ blur: s.blur * S, offset: { x: s.x * S, y: -s.y * S }, spread: s.spread * S, fill: s.color, inner: s.inset });
        }
        if (n.outline && !ring) ring = { weight: round(n.outline.w * S), fill: n.outline.color, align: 'outside' };
        // The border and the ring keep their own slots, so one never tweens into the other.
        if (border || ring) props.stroke = [border ?? NONE.inside, ring ?? NONE.outside];
        if (shadows.length) props.shadow = shadows;

        add({ id: n.id, parent, type: 'rect', props, owner: n.id, z: n.z });

        if (!uniform) {
            const edges = [
                ['top', t, { x: n.x, y: n.y, w: n.w, h: t.w }],
                ['right', r, { x: n.x + n.w - r.w, y: n.y, w: r.w, h: n.h }],
                ['bottom', b, { x: n.x, y: n.y + n.h - b.w, w: n.w, h: b.w }],
                ['left', l, { x: n.x, y: n.y, w: l.w, h: n.h }],
            ] as const;
            for (const [side, edge, area] of edges) {
                if (edge.w && edge.color) add({ id: `${n.id}-border-${side}`, parent: n.id, type: 'rect', owner: n.id, z: 0, props: { ...place(area, box), fill: edge.color } });
            }
        }
        if (n.shapes && n.w && n.h) {
            n.shapes.forEach((shape, i) => {
                const props: Record<string, unknown> = { x: 0, y: 0, width: round(n.w * S), height: round(n.h * S), data: unitPath(shape.d, shape.matrix, n.w, n.h) };
                if (shape.fill) props.fill = shape.fill;
                if (shape.stroke && shape.weight) {
                    props.stroke = [{ weight: round(shape.weight * S), fill: shape.stroke, align: 'center', cap: shape.cap, join: shape.join, ...(shape.dash ? { dash: shape.dash.map((v) => round(v * S)) } : {}) }];
                }
                add({ id: `${n.id}-shape${i}`, parent: n.id, type: 'path', props, owner: n.id, z: 0 });
            });
        }
        for (const child of [...n.children].sort((a, b) => ('z' in a ? a.z : 0) - ('z' in b ? b.z : 0))) {
            if ('text' in child) text(child, n.id, box, n.id);
            else visit(child, n.id, box);
        }
    };

    add({ id: FRAME, parent: '', type: 'rect', owner: FRAME, z: 0, props: { x: 0, y: 0, width: o.width, height: o.height, fill: state.background, clip: true } });
    for (const child of [...state.root.children].sort((a, b) => ('z' in a ? a.z : 0) - ('z' in b ? b.z : 0))) {
        if ('text' in child) text(child, FRAME, screen, FRAME);
        else visit(child, FRAME, screen);
    }
    return out;
}

export function easingOf(css: string): Easing {
    const named: Record<string, number[]> = { ease: [0.25, 0.1, 0.25, 1], 'ease-in': [0.42, 0, 1, 1], 'ease-out': [0, 0, 0.58, 1], 'ease-in-out': [0.42, 0, 0.58, 1] };
    const v = named[css] ?? css.match(/cubic-bezier\(([^)]+)\)/)?.[1].split(',').map(Number);
    if (!v) return { kind: 'linear' };
    const [x1, y1, x2, y2] = v;
    return { kind: 'custom', args: [{ x: 0, y: 0, out: { x: x1, y: y1 } }, { x: 1, y: 1, in: { x: round(x2 - 1), y: round(y2 - 1) } }] };
}

interface Timing {
    delay: number;
    duration: number;
    easing: Easing;
}

const timingOf = (a: PageAnimation): Timing => ({
    delay: a.delay / 1000,
    duration: a.duration / 1000,
    easing: easingOf(a.frames[0]?.easing && a.frames[0].easing !== 'linear' ? a.frames[0].easing : a.easing),
});

/** Which CSS properties' transitions carry each kind of change. */
const CARRIES = {
    move: ['translate', 'transform', 'left', 'top', 'right', 'bottom', 'width', 'height', 'margin-left', 'margin-top'],
    size: ['width', 'height', 'translate', 'transform', 'max-height', 'grid-template-rows'],
    turn: ['rotate', 'transform'],
    opacity: ['opacity'],
    fill: ['background-color', 'color', 'fill'],
    stroke: ['box-shadow', 'border-top-color', 'border-color', 'outline-color'],
    shadow: ['box-shadow'],
};

export interface Converted {
    nodes: UiNode[];
    commands: UiCommand[];
    fonts: UiFont[];
}

type ScaleKeys = ['scale'] | ['scaleX', 'scaleY'];

/** The engine multiplies `scale` by `scaleX`/`scaleY`, so one animation writes one or the others. */
const scaleKeys = (poses: Array<Record<string, number>>): ScaleKeys => (poses.every((p) => p.scaleX === p.scaleY) ? ['scale'] : ['scaleX', 'scaleY']);

export function convert(states: PageState[], o: ConvertOptions): Converted {
    const fonts = new Map<string, UiFont>();
    // A selection is centred in the frame; a whole page keeps the viewport's own coordinates.
    const first = states[0].root;
    const selection = first.id === 'selection' ? first : null;
    const origin = selection ? { x: selection.x + selection.w / 2 - o.width / o.scale / 2, y: selection.y + selection.h / 2 - o.height / o.scale / 2 } : { x: 0, y: 0 };
    const records = states.map((s) => flatten(s, origin, o, fonts));

    const nodes = new Map<string, UiNode>();
    const current = new Map<string, string>(); // record id -> the node now standing for it
    const siblings = new Map<string, string[]>(); // parent node -> children, back to front
    const versions = new Map<string, number>();
    const shadowCount = new Map<string, number>();
    const looping = new Set<string>();
    const commands: UiCommand[] = [];
    const idOf = (key: string) => `${o.prefix}${key}`;

    const command = (type: string, key: string, at: number, args: Record<string, unknown>, t?: Timing, loop?: UiCommand['loop']) => {
        commands.push({
            id: `${o.prefix}c${commands.length}`,
            type,
            targetId: idOf(key),
            at: round(at + (t?.delay ?? 0)),
            duration: round(t?.duration ?? 0),
            ...(t?.easing && t.duration ? { easing: t.easing } : {}),
            args,
            ...(loop ? { loop } : {}),
        });
    };

    /** A layer's values part-way through a CSS keyframe animation, relative to where it rests. */
    const posed = (rest: Record<string, unknown>, frame: PageFrame): Record<string, number> => {
        const height = frame.height !== undefined ? frame.height * o.scale : (rest.height as number);
        return {
            opacity: frame.opacity ?? (rest.opacity as number | undefined) ?? 1,
            x: round((rest.x as number) + (frame.x ?? 0) * o.scale),
            // A box growing in height keeps its top edge where it is.
            y: round((rest.y as number) - (frame.y ?? 0) * o.scale + ((rest.height as number) - height) / 2),
            scaleX: round(frame.scaleX ?? 1),
            scaleY: round(frame.scaleY ?? 1),
            rotation: round(frame.rotation || ((rest.rotation as number | undefined) ?? 0)),
            height: round(height),
        };
    };

    /** The commands taking a layer from one posed look to another. */
    const tween = (key: string, at: number, from: Record<string, number>, to: Record<string, number>, size: ScaleKeys, t: Timing, loop?: UiCommand['loop']) => {
        if (from.opacity !== to.opacity) command('fadeTo', key, at, { opacity: to.opacity }, t, loop);
        if (from.x !== to.x || from.y !== to.y) command('moveTo', key, at, { x: to.x, y: to.y }, t, loop);
        if (from.scaleX !== to.scaleX || from.scaleY !== to.scaleY) {
            command('scaleTo', key, at, Object.fromEntries(size.map((k) => [k, k === 'scaleY' ? to.scaleY : to.scaleX])), t, loop);
        }
        if (from.rotation !== to.rotation) command('rotateTo', key, at, { rotation: to.rotation }, t, loop);
        if (from.height !== to.height) command('layoutTo', key, at, { height: to.height }, t, loop);
    };

    /**
     * Plays a keyframe animation on a layer as commands, leaving it posed at the first frame. `children` are moved
     * against a height change so they stay pinned to the top.
     */
    const play = (key: string, rest: Record<string, unknown>, a: PageAnimation, at: number, children: Array<{ key: string; props: Record<string, unknown> }> = []) => {
        const node = nodes.get(key)!;
        const poses = a.frames.map((f) => posed(rest, f));
        const start = poses[0];
        const size = scaleKeys(poses);
        const apply = (p: Record<string, number>) => {
            if (p.opacity !== 1 || node.props.opacity !== undefined) node.props.opacity = p.opacity;
            node.props.x = p.x;
            node.props.y = p.y;
            for (const k of size) {
                const value = k === 'scaleY' ? p.scaleY : p.scaleX;
                node.props[k] = value === 1 ? undefined : value;
            }
            if (p.rotation || node.props.rotation !== undefined) node.props.rotation = p.rotation;
            node.props.height = p.height;
        };
        if (poses.some((p) => p.opacity !== start.opacity)) node.props.blend = 'normal';
        const childAt = (c: { props: Record<string, unknown> }, p: Record<string, number>) => round((c.props.y as number) - ((rest.height as number) - p.height) / 2);
        const pinChildren = (from: Record<string, number>, to: Record<string, number>, t: Timing, when: number) => {
            if (from.height === to.height) return;
            for (const c of children) command('moveTo', c.key, when, { x: c.props.x, y: childAt(c, to) }, t);
        };

        if (a.infinite) {
            // An endless animation loops from its first pose to the one furthest from it.
            let peak = poses.length - 1;
            for (let i = 1; i < poses.length; i++) {
                const differs = (p: Record<string, number>) => Object.keys(p).some((k) => p[k] !== start[k]);
                if (differs(poses[i])) {
                    peak = i;
                    if (a.frames[i].offset < 1) break;
                }
            }
            const offset = a.frames[peak].offset || 1;
            const t = { ...timingOf(a), duration: (a.duration / 1000) * offset };
            apply(start);
            const target = { ...poses[peak] };
            if (a.frames[peak].rotation === 0 && offset === 1 && a.frames.some((f) => f.rotation !== undefined)) target.rotation = start.rotation + 360;
            tween(key, at, start, target, size, t, { count: null, ...(offset < 1 || a.alternate ? { direction: 'alternate' } : {}) });
            return;
        }
        apply(start);
        for (let i = 1; i < poses.length; i++) {
            const span = a.frames[i].offset - a.frames[i - 1].offset;
            const t: Timing = { delay: (a.delay + a.duration * a.frames[i - 1].offset) / 1000, duration: (a.duration * span) / 1000, easing: timingOf({ ...a, frames: [a.frames[i - 1]] }).easing };
            tween(key, at, poses[i - 1], poses[i], size, t);
            pinChildren(poses[i - 1], poses[i], t, at);
        }
        if (children.length && start.height !== (rest.height as number)) {
            for (const c of children) nodes.get(c.key)!.props.y = childAt(c, start);
        }
    };

    states.forEach((state, i) => {
        const now = records[i];
        const before = i ? records[i - 1] : new Map<string, Record_>();
        const anims = state.animations;
        const keyframesOf = (id: string) => anims.filter((a) => a.name && a.id === id && a.frames.length > 1);
        const ancestors = (rec: Record_, map: Map<string, Record_>): string[] => {
            const list = [rec.owner];
            for (let p = rec.parent; p; p = map.get(p)?.parent ?? '') list.push(p);
            return list;
        };
        // While a box grows or shrinks, whatever it pushes along moves with its timing.
        const reflow = anims.find((a) => (a.property && /height|width/.test(a.property)) || (a.name && a.frames.some((f) => f.height !== undefined || f.width !== undefined)));
        const timing = (rec: Record_, kind: keyof typeof CARRIES): Timing | undefined => {
            for (const id of ancestors(rec, now)) {
                const a = anims.find((a) => a.id === id && a.property && CARRIES[kind].includes(a.property));
                if (a) return timingOf(a);
            }
            if (kind === 'move' || kind === 'size') {
                if (reflow) return timingOf(reflow);
                if (state.scrolled) return { delay: 0, duration: 0.6, easing: easingOf('ease-in-out') };
            }
        };
        const identity = (r: Record_) => JSON.stringify([r.type, r.props.text, r.props.fontFamily, r.props.fontSize, r.props.fontWeight, r.props.textDecoration, r.props.data]);

        // Gone: play its exit, then end the layer.
        for (const [id, rec] of before) {
            const still = now.get(id);
            if (still && identity(still) === identity(rec)) continue;
            const key = current.get(id)!;
            // A wrapper with no motion of its own stays as long as anything inside it is still leaving.
            const family = new Set(ancestors(rec, before));
            for (const other of before.values()) if (ancestors(other, before).includes(rec.owner)) family.add(other.owner);
            let leave = 0;
            for (const a of anims) if (a.name && !a.infinite && family.has(a.id)) leave = Math.max(leave, (a.delay + a.duration) / 1000);
            if (rec.id === rec.owner) {
                for (const a of keyframesOf(rec.owner)) {
                    const poses = a.frames.map((f) => posed(rec.props, f));
                    const rest = posed(rec.props, { offset: 0, easing: 'linear' });
                    if (poses.some((p) => p.opacity !== rest.opacity)) nodes.get(key)!.props.blend = 'normal';
                    let from = rest;
                    for (let f = 1; f < poses.length; f++) {
                        const span = a.frames[f].offset - a.frames[f - 1].offset;
                        tween(key, state.at, from, poses[f], scaleKeys([rest, ...poses]), { delay: (a.delay + a.duration * a.frames[f - 1].offset) / 1000, duration: (a.duration * span) / 1000, easing: timingOf(a).easing });
                        from = poses[f];
                    }
                }
            }
            nodes.get(key)!.endAt = round(state.at + leave);
            current.delete(id);
        }

        const after = new Map<string, string>(); // parent -> the sibling last seen, so newcomers slot into paint order
        const entering: Array<{ key: string; rec: Record_ }> = [];
        for (const [id, rec] of now) {
            let key = current.get(id);
            const parent = rec.parent ? current.get(rec.parent)! : '';
            if (!key) {
                const n = (versions.get(id) ?? 0) + 1;
                versions.set(id, n);
                key = n > 1 ? `${id}-v${n}` : id;
                current.set(id, key);
                nodes.set(key, { id: idOf(key), type: rec.type, parentId: parent ? idOf(parent) : null, layerOrder: 0, props: { ...rec.props }, ...(i ? { startAt: round(state.at) } : {}) });
                const list = siblings.get(parent) ?? [];
                list.splice(list.indexOf(after.get(parent)!) + 1, 0, key);
                siblings.set(parent, list);
                if (rec.id === rec.owner) entering.push({ key, rec });
            } else {
                const was = before.get(id)!.props;
                const is = rec.props;
                const change = (kind: keyof typeof CARRIES, type: string, args: Record<string, unknown>) => command(type, key!, state.at, args, timing(rec, kind));
                if (was.x !== is.x || was.y !== is.y) change('move', 'moveTo', { x: is.x, y: is.y });
                if (was.width !== is.width || was.height !== is.height) change('size', 'layoutTo', { width: is.width, height: is.height });
                if ((was.rotation ?? 0) !== (is.rotation ?? 0)) change('turn', 'rotateTo', { rotation: is.rotation ?? 0 });
                if ((was.opacity ?? 1) !== (is.opacity ?? 1)) {
                    nodes.get(key)!.props.blend = 'normal';
                    change('opacity', 'fadeTo', { opacity: is.opacity ?? 1 });
                }
                // CSS fades to and from transparent without passing through grey, so the clear end keeps its hue.
                if (!same(was.fill, is.fill)) {
                    const plain = (v: unknown) => (typeof v === 'string' ? v : undefined);
                    if (was.fill === undefined && plain(is.fill) && nodes.get(key)!.props.fill === undefined) nodes.get(key)!.props.fill = clear(plain(is.fill)!);
                    change('fill', 'fillTo', { fill: is.fill ?? (plain(was.fill) ? clear(plain(was.fill)!) : '#00000000') });
                }
                if (!same(was.stroke, is.stroke)) {
                    const from = (was.stroke as unknown[]) ?? [NONE.inside, NONE.outside];
                    const to = (is.stroke as unknown[]) ?? [NONE.inside, NONE.outside];
                    // A ring is a box-shadow: without a box-shadow transition it snaps while the border colour fades.
                    const eased = anims.some((a) => a.id === rec.owner && a.property === 'box-shadow');
                    if (!eased && !same(from[1], to[1])) command('strokeTo', key, state.at, { stroke: [from[0], to[1]] });
                    if (eased || !same(from[0], to[0])) change('stroke', 'strokeTo', { stroke: to });
                }
                if (!same(was.shadow, is.shadow)) {
                    const list = [...((is.shadow as unknown[]) ?? [])];
                    const count = Math.max(shadowCount.get(key) ?? 0, (was.shadow as unknown[] | undefined)?.length ?? 0, list.length);
                    shadowCount.set(key, count);
                    while (list.length < count) list.push({ blur: 0, spread: 0, offset: { x: 0, y: 0 }, fill: '#00000000' });
                    change('shadow', 'shadowTo', { shadow: list });
                }
                if (!same(was.effects, is.effects)) change('opacity', 'effectTo', { effects: is.effects ?? [] });
                // An animation restarted on a layer that was already there.
                if (rec.id === rec.owner) for (const a of keyframesOf(rec.owner).filter((a) => !a.infinite)) play(key, is, a, state.at);
            }
            after.set(parent, key);
        }

        // Entrances run once every layer exists, so a growing box can hold its children still.
        for (const { key, rec } of entering) {
            for (const a of keyframesOf(rec.owner)) {
                if (a.infinite) {
                    if (looping.has(key)) continue;
                    looping.add(key);
                }
                const children = [...now.values()].filter((r) => r.parent === rec.id).map((r) => ({ key: current.get(r.id)!, props: r.props }));
                play(key, rec.props, a, state.at, children);
            }
        }
    });

    for (const list of siblings.values()) list.forEach((key, i) => (nodes.get(key)!.layerOrder = i + 1));
    for (const [key, node] of nodes) if (key.startsWith('cursor') && node.type === 'rect') node.layerOrder = 100_000;
    for (const node of nodes.values()) for (const [k, v] of Object.entries(node.props)) if (v === undefined) delete node.props[k];
    return { nodes: [...nodes.values()], commands, fonts: [...fonts.values()] };
}

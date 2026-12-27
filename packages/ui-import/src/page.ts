/**
 * The script injected into the page being imported. It only reads what the browser computed: nothing here guesses at
 * CSS. `installPageProbe` is sent over as its own source text, so it can use nothing outside itself.
 */

export interface PageColorStop {
    color: string;
    offset?: number;
}

export interface PageShadow {
    x: number;
    y: number;
    blur: number;
    spread: number;
    inset: boolean;
    color: string;
}

export interface PageShape {
    /** Path data in the shape's own coordinates. */
    d: string;
    /** Maps those to CSS px from the SVG's top-left corner: `[a, b, c, d, e, f]`. */
    matrix: number[];
    fill: string | null;
    stroke: string | null;
    weight: number;
    cap: string;
    join: string;
    dash?: number[];
}

export interface PageElement {
    id: string;
    cursor?: boolean;
    /** The box as drawn, in CSS px from the viewport's top-left, without its own rotation. */
    x: number;
    y: number;
    w: number;
    h: number;
    rotation: number;
    opacity: number;
    fill: string | null;
    gradient?: { type: 'linear' | 'radial' | 'conic'; angle: number; stops: PageColorStop[] };
    image?: { src: string; fit: string };
    radius: number[];
    borders: Array<{ w: number; color: string | null; dash?: boolean }>;
    shadows: PageShadow[];
    outline?: { w: number; color: string };
    clip: boolean;
    backdrop: number;
    blur: number;
    z: number;
    shapes?: PageShape[];
    children: Array<PageElement | PageText>;
}

export interface PageText {
    id: string;
    text: string;
    x: number;
    y: number;
    w: number;
    h: number;
    size: number;
    weight: number;
    italic: boolean;
    family: string;
    spacing: number;
    color: string | null;
    decoration?: 'underline' | 'line-through';
}

export interface PageFrame {
    offset: number;
    easing: string;
    opacity?: number;
    x?: number;
    y?: number;
    scaleX?: number;
    scaleY?: number;
    rotation?: number;
    width?: number;
    height?: number;
}

export interface PageAnimation {
    id: string;
    property: string | null;
    name: string | null;
    duration: number;
    delay: number;
    easing: string;
    infinite: boolean;
    alternate: boolean;
    frames: PageFrame[];
}

export function installPageProbe(firstId: number): void {
    const w = window as unknown as Record<string, unknown>;
    if (w.__ui) return;
    let next = firstId;
    const idOf = (el: Element): string => {
        const data = (el as HTMLElement).dataset;
        if (!data.mi) {
            const name = el.hasAttribute('data-ui-cursor') ? 'cursor' : data.slot || el.getAttribute('role') || el.tagName.toLowerCase();
            data.mi = `${name.replace(/[^a-zA-Z0-9-]/g, '')}-${++next}`;
        }
        return data.mi;
    };
    const probe = document.createElement('div');
    probe.style.display = 'none';
    probe.setAttribute('data-ui-probe', '');
    document.documentElement.appendChild(probe);

    const colors = new Map<string, string | null>();
    /** Any CSS colour (oklch, color-mix, ...) to `#rrggbbaa`; null when it paints nothing. */
    const color = (c: string | null | undefined): string | null => {
        if (!c || c === 'none') return null;
        const hit = colors.get(c);
        if (hit !== undefined) return hit;
        probe.style.color = '';
        probe.style.color = `color(from ${c} srgb r g b / alpha)`;
        const m = getComputedStyle(probe).color.match(/color\(srgb ([\d.e+-]+) ([\d.e+-]+) ([\d.e+-]+)(?: \/ ([\d.e+-]+))?\)/);
        let out: string | null = null;
        if (m) {
            const a = m[4] === undefined ? 1 : +m[4];
            const hex = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
            if (a > 0.001) out = `#${hex(+m[1])}${hex(+m[2])}${hex(+m[3])}${hex(a)}`;
        }
        colors.set(c, out);
        return out;
    };
    const px = (v: string) => parseFloat(v) || 0;
    /** Splits at top-level commas. */
    const list = (s: string): string[] => {
        const out: string[] = [];
        let depth = 0;
        let last = 0;
        for (let i = 0; i < s.length; i++) {
            if (s[i] === '(') depth++;
            else if (s[i] === ')') depth--;
            else if (s[i] === ',' && !depth) {
                out.push(s.slice(last, i).trim());
                last = i + 1;
            }
        }
        out.push(s.slice(last).trim());
        return out;
    };
    const COLOR = /(?:rgba?|oklch|oklab|color|lab|lch|hsla?)\((?:[^()]|\([^()]*\))*\)|#[0-9a-fA-F]{3,8}|\btransparent\b/;

    const shadows = (v: string): PageShadow[] => {
        if (v === 'none') return [];
        const out: PageShadow[] = [];
        for (const s of list(v)) {
            const col = s.match(COLOR)?.[0] ?? '';
            const rest = s.replace(col, '').trim().split(/\s+/);
            const [x, y, blur, spread] = rest.filter((t) => t !== 'inset').map(px);
            const c = color(col);
            if (c && (x || y || blur || spread)) out.push({ x, y, blur: blur ?? 0, spread: spread ?? 0, inset: rest.includes('inset'), color: c });
        }
        return out;
    };

    const gradient = (image: string): PageElement['gradient'] => {
        const layer = list(image).find((l) => /^(repeating-)?(linear|radial|conic)-gradient\(/.test(l));
        if (!layer) return undefined;
        const type = layer.includes('linear-gradient') ? 'linear' : layer.includes('radial-gradient') ? 'radial' : 'conic';
        const parts = list(layer.slice(layer.indexOf('(') + 1, -1));
        let angle = 180;
        const first = parts[0];
        if (!COLOR.test(first)) {
            parts.shift();
            const deg = first.match(/(-?[\d.]+)deg/);
            if (deg) angle = +deg[1];
            else if (first.startsWith('to ')) {
                const sides: Record<string, number> = { top: 0, right: 90, bottom: 180, left: 270, 'top right': 45, 'right top': 45, 'bottom right': 135, 'right bottom': 135, 'bottom left': 225, 'left bottom': 225, 'top left': 315, 'left top': 315 };
                angle = sides[first.slice(3)] ?? 180;
            }
        }
        const stops: PageColorStop[] = [];
        for (const part of parts) {
            const col = part.match(COLOR)?.[0];
            if (!col) continue;
            const at = part.replace(col, '').match(/(-?[\d.]+)%/);
            stops.push({ color: color(col) ?? '#00000000', ...(at ? { offset: +at[1] / 100 } : {}) });
        }
        return stops.length > 1 ? { type, angle, stops } : undefined;
    };

    const firstFamily = (v: string) => (list(v)[0] ?? '').replace(/^["']|["']$/g, '');
    const measure = document.createElement('canvas').getContext('2d')!;
    const textStyle = (cs: CSSStyleDeclaration, col?: string) => {
        const decoration = cs.textDecorationLine.includes('underline') ? 'underline' : cs.textDecorationLine.includes('line-through') ? 'line-through' : undefined;
        return {
            size: px(cs.fontSize),
            weight: +cs.fontWeight,
            italic: cs.fontStyle === 'italic',
            family: firstFamily(cs.fontFamily),
            spacing: cs.letterSpacing === 'normal' ? 0 : px(cs.letterSpacing),
            color: color(col ?? cs.color),
            ...(decoration ? { decoration: decoration as 'underline' | 'line-through' } : {}),
        };
    };
    const cased = (t: string, cs: CSSStyleDeclaration) =>
        cs.textTransform === 'uppercase' ? t.toUpperCase()
            : cs.textTransform === 'lowercase' ? t.toLowerCase()
                : cs.textTransform === 'capitalize' ? t.replace(/(^|\s)\S/g, (c) => c.toUpperCase())
                    : t;

    /** The lines a text node broke into, each with its own box. */
    const textLines = (node: Text) => {
        const range = document.createRange();
        const lines: Array<{ top: number; left: number; right: number; bottom: number; text: string; gap: string }> = [];
        const re = /[^\s-]+-*\s*|-+\s*/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(node.data))) {
            const word = m[0].trimEnd();
            range.setStart(node, m.index);
            range.setEnd(node, m.index + word.length);
            const r = range.getBoundingClientRect();
            if (!r.width) continue;
            const line = lines[lines.length - 1];
            if (line && Math.abs(line.top - r.top) < r.height / 2) {
                line.right = Math.max(line.right, r.right);
                line.text += line.gap + word;
                line.gap = m[0].slice(word.length);
            } else lines.push({ top: r.top, bottom: r.bottom, left: r.left, right: r.right, text: word, gap: m[0].slice(word.length) });
        }
        return lines.map((l) => ({ text: l.text.replace(/\s+/g, ' '), x: l.left, y: l.top, w: l.right - l.left, h: l.bottom - l.top }));
    };

    /** What shows of one line cut off by `text-overflow: ellipsis` or a line clamp. */
    const fit = (text: string, width: number, cs: CSSStyleDeclaration): string => {
        measure.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        if (measure.measureText(text).width <= width + 0.5) return text;
        let cut = text;
        while (cut && measure.measureText(`${cut}…`).width > width) cut = cut.slice(0, -1);
        return `${cut.trimEnd()}…`;
    };

    const geometry = (s: Element): string | null => {
        const n = (a: string) => +(s.getAttribute(a) ?? 0);
        const tag = s.tagName.toLowerCase();
        if (tag === 'path') return s.getAttribute('d');
        if (tag === 'circle' || tag === 'ellipse') {
            const rx = tag === 'circle' ? n('r') : n('rx');
            const ry = tag === 'circle' ? n('r') : n('ry');
            return rx && ry ? `M ${n('cx') + rx} ${n('cy')} A ${rx} ${ry} 0 1 1 ${n('cx') - rx} ${n('cy')} A ${rx} ${ry} 0 1 1 ${n('cx') + rx} ${n('cy')} Z` : null;
        }
        if (tag === 'line') return `M ${n('x1')} ${n('y1')} L ${n('x2')} ${n('y2')}`;
        if (tag === 'polyline' || tag === 'polygon') return `M ${(s.getAttribute('points') ?? '').trim().split(/[\s,]+/).join(' ')}${tag === 'polygon' ? ' Z' : ''}`;
        if (tag === 'rect') {
            const r = (s as SVGGraphicsElement).getBBox();
            const radius = Math.min(n('rx') || n('ry'), r.width / 2, r.height / 2);
            const { x, y, width, height } = r;
            if (!width || !height) return null;
            return radius
                ? `M ${x + radius} ${y} L ${x + width - radius} ${y} A ${radius} ${radius} 0 0 1 ${x + width} ${y + radius} L ${x + width} ${y + height - radius} A ${radius} ${radius} 0 0 1 ${x + width - radius} ${y + height} L ${x + radius} ${y + height} A ${radius} ${radius} 0 0 1 ${x} ${y + height - radius} L ${x} ${y + radius} A ${radius} ${radius} 0 0 1 ${x + radius} ${y} Z`
                : `M ${x} ${y} L ${x + width} ${y} L ${x + width} ${y + height} L ${x} ${y + height} Z`;
        }
        return null;
    };

    const svg = (root: SVGSVGElement) => {
        const shapes: PageShape[] = [];
        const texts: PageText[] = [];
        const paint = (value: string): string | null => {
            if (value === 'none') return null;
            const ref = value.match(/url\(["']?#([^"')]+)/);
            if (!ref) return color(value);
            const stop = document.getElementById(ref[1])?.querySelector('stop');
            return stop ? color(getComputedStyle(stop).stopColor) : null;
        };
        const walk = (el: Element, opacity: number) => {
            for (const s of el.children) {
                const tag = s.tagName.toLowerCase();
                if (['defs', 'clippath', 'mask', 'title', 'desc', 'style', 'lineargradient', 'radialgradient'].includes(tag)) continue;
                const st = getComputedStyle(s);
                if (st.display === 'none' || st.visibility === 'hidden') continue;
                const alpha = opacity * +st.opacity;
                const faded = (hex: string | null, extra: string) => hex && `${hex.slice(0, 7)}${Math.round(parseInt(hex.slice(7), 16) * alpha * +extra).toString(16).padStart(2, '0')}`;
                if (tag === 'text') {
                    const r = s.getBoundingClientRect();
                    const content = (s.textContent ?? '').trim();
                    if (content && r.width) texts.push({ id: idOf(s), text: content, x: r.left, y: r.top, w: r.width, h: r.height, ...textStyle(st, st.fill) });
                    continue;
                }
                const d = geometry(s);
                if (d) {
                    // Relative to the svg's own box, so its CSS rotation stays a property that can animate.
                    const m = (s as SVGGraphicsElement).getCTM();
                    if (!m) continue;
                    const fill = faded(paint(st.fill), st.fillOpacity);
                    const stroke = faded(paint(st.stroke), st.strokeOpacity);
                    const dash = st.strokeDasharray === 'none' ? undefined : st.strokeDasharray.split(/[\s,]+/).map(px);
                    const scale = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
                    if (fill || (stroke && px(st.strokeWidth))) shapes.push({ d, matrix: [m.a, m.b, m.c, m.d, m.e, m.f], fill, stroke, weight: px(st.strokeWidth) * scale, cap: st.strokeLinecap, join: st.strokeLinejoin, ...(dash ? { dash: dash.map((v) => v * scale) } : {}) });
                } else walk(s, alpha);
            }
        };
        walk(root, 1);
        return { shapes, texts };
    };

    const rotationOf = (cs: CSSStyleDeclaration): number => {
        let angle = 0;
        if (cs.transform !== 'none') {
            const m = new DOMMatrixReadOnly(cs.transform);
            angle = (Math.atan2(m.b, m.a) * 180) / Math.PI;
        }
        if (cs.rotate && cs.rotate !== 'none') angle += px(cs.rotate.split(' ').pop()!);
        return Math.abs(angle) < 0.05 ? 0 : angle;
    };

    /** A `::before`/`::after` that paints a box of its own (an indicator, a divider). */
    const pseudo = (el: Element, which: '::before' | '::after', host: DOMRect, hostStyle: CSSStyleDeclaration, id: string): PageElement | null => {
        const cs = getComputedStyle(el, which);
        if (cs.content === 'none' || cs.display === 'none' || cs.position !== 'absolute' || cs.visibility === 'hidden') return null;
        if (hostStyle.position === 'static') return null;
        const fill = color(cs.backgroundColor);
        const width = px(cs.width);
        const height = px(cs.height);
        if (!fill || !width || !height || +cs.opacity === 0) return null;
        const left = cs.left !== 'auto' ? px(cs.left) : host.width - width - px(cs.right);
        const top = cs.top !== 'auto' ? px(cs.top) : host.height - height - px(cs.bottom);
        const r = Math.min(px(cs.borderTopLeftRadius), width / 2, height / 2);
        return { id: `${id}-${which.slice(2)}`, x: host.left + left, y: host.top + top, w: width, h: height, rotation: 0, opacity: +cs.opacity, fill, radius: [r, r, r, r], borders: [{ w: 0, color: null }, { w: 0, color: null }, { w: 0, color: null }, { w: 0, color: null }], shadows: [], clip: false, backdrop: 0, blur: 0, z: 0, children: [] };
    };

    const walk = (el: Element): PageElement | null => {
        if (['SCRIPT', 'STYLE', 'LINK', 'NOSCRIPT', 'TEMPLATE', 'META', 'IFRAME', 'NEXTJS-PORTAL', 'VITE-ERROR-OVERLAY'].includes(el.tagName) || el === probe) return null;
        const cs = getComputedStyle(el);
        if (cs.display === 'none') return null;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 1 && rect.height <= 1 && !el.children.length) return null;
        // Screen-reader text is clipped to a pixel.
        if (cs.position === 'absolute' && rect.width <= 1 && rect.height <= 1) return null;
        const hidden = cs.visibility === 'hidden';
        const tag = el.tagName.toLowerCase();
        if (hidden && (tag === 'input' || !el.children.length)) return null;
        const rotation = rotationOf(cs);
        const html = el as HTMLElement;
        const box = rotation && html.offsetWidth ? { x: rect.left + rect.width / 2 - html.offsetWidth / 2, y: rect.top + rect.height / 2 - html.offsetHeight / 2, w: html.offsetWidth, h: html.offsetHeight } : { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
        const z = cs.position !== 'static' && cs.zIndex !== 'auto' ? +cs.zIndex : 0;
        const node: PageElement = {
            id: idOf(el),
            ...(el.hasAttribute('data-ui-cursor') ? { cursor: true } : {}),
            ...box,
            rotation,
            opacity: +cs.opacity,
            fill: hidden ? null : color(cs.backgroundColor),
            radius: (['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'] as const).map((c) => {
                const v = cs[`border${c}Radius`];
                return Math.min(v.endsWith('%') ? (px(v) / 100) * box.w : px(v), box.w / 2, box.h / 2);
            }),
            borders: (['Top', 'Right', 'Bottom', 'Left'] as const).map((s) =>
                hidden || cs[`border${s}Style`] === 'none' || cs[`border${s}Style`] === 'hidden'
                    ? { w: 0, color: null }
                    : { w: px(cs[`border${s}Width`]), color: color(cs[`border${s}Color`]), ...(cs[`border${s}Style`] === 'dashed' ? { dash: true } : {}) },
            ),
            shadows: hidden ? [] : shadows(cs.boxShadow),
            clip: [cs.overflow, cs.overflowX, cs.overflowY].some((o) => o === 'hidden' || o === 'clip' || o === 'auto' || o === 'scroll') && tag !== 'html' && tag !== 'body',
            backdrop: Math.max(...[cs, getComputedStyle(el, '::before')].map((c) => px(c.backdropFilter.match(/blur\(([\d.]+)px/)?.[1] ?? '0'))),
            blur: px(cs.filter.match(/blur\(([\d.]+)px/)?.[1] ?? '0'),
            z,
            children: [],
        };
        if (cs.outlineStyle !== 'none' && px(cs.outlineWidth) && !hidden) {
            const c = color(cs.outlineColor);
            if (c) node.outline = { w: px(cs.outlineWidth), color: c };
        }
        // `background-clip: padding-box` under a see-through border paints a box that much smaller.
        const [top, right, bottom, left] = node.borders;
        if (cs.backgroundClip === 'padding-box' && node.fill && !node.shadows.length && !node.outline && node.borders.every((b) => !b.color)) {
            node.x += left.w;
            node.y += top.w;
            node.w -= left.w + right.w;
            node.h -= top.w + bottom.w;
            node.radius = node.radius.map((r) => Math.max(0, r - top.w));
        }
        if (!hidden && cs.backgroundImage !== 'none') {
            const g = gradient(cs.backgroundImage);
            if (g) node.gradient = g;
            const url = cs.backgroundImage.match(/url\(["']?(.*?)["']?\)/);
            if (url) node.image = { src: url[1], fit: cs.backgroundSize === 'contain' ? 'fit' : 'fill' };
        }
        if (tag === 'svg') {
            const { shapes, texts } = svg(el as SVGSVGElement);
            node.shapes = shapes;
            node.children = texts;
            return node;
        }
        if (tag === 'img') {
            const img = el as HTMLImageElement;
            if (img.currentSrc || img.src) node.image = { src: img.currentSrc || img.src, fit: cs.objectFit === 'contain' || cs.objectFit === 'scale-down' ? 'fit' : cs.objectFit === 'cover' ? 'fill' : 'stretch' };
            return node;
        }
        if (tag === 'canvas' || tag === 'video') {
            try {
                if (tag === 'canvas') node.image = { src: (el as HTMLCanvasElement).toDataURL(), fit: 'stretch' };
                else {
                    const v = el as HTMLVideoElement;
                    const c = document.createElement('canvas');
                    c.width = v.videoWidth;
                    c.height = v.videoHeight;
                    c.getContext('2d')!.drawImage(v, 0, 0);
                    node.image = { src: c.toDataURL(), fit: 'fill' };
                }
            } catch { /* a tainted canvas cannot be read */ }
            return node;
        }
        if (tag === 'input' || tag === 'textarea' || tag === 'select') {
            const input = el as HTMLInputElement;
            if (['checkbox', 'radio', 'hidden', 'range', 'file', 'color'].includes(input.type) || box.w <= 1) return node;
            const select = el as unknown as HTMLSelectElement;
            const value = tag === 'select' ? (select.selectedOptions[0]?.text ?? '') : input.type === 'password' ? '•'.repeat(input.value.length) : input.value;
            const shown = value || input.placeholder || '';
            if (shown) {
                const st = textStyle(cs, value ? cs.color : getComputedStyle(el, '::placeholder').color);
                measure.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
                const left = box.x + px(cs.borderLeftWidth) + px(cs.paddingLeft);
                const width = box.w - px(cs.borderLeftWidth) - px(cs.paddingLeft) - px(cs.paddingRight) - px(cs.borderRightWidth);
                const height = st.size * 1.21;
                const line = cs.lineHeight === 'normal' ? height : px(cs.lineHeight);
                let lines: string[] = [fit(shown, width, cs)];
                if (tag === 'textarea') {
                    lines = [];
                    for (const paragraph of shown.split('\n')) {
                        let current = '';
                        for (const word of paragraph.split(' ')) {
                            const tried = current ? `${current} ${word}` : word;
                            if (current && measure.measureText(tried).width > width) {
                                lines.push(current);
                                current = word;
                            } else current = tried;
                        }
                        lines.push(current);
                    }
                }
                lines.forEach((text, i) => {
                    if (!text) return;
                    const textWidth = measure.measureText(text).width;
                    const x = cs.textAlign === 'center' ? left + (width - textWidth) / 2 : cs.textAlign === 'right' || cs.textAlign === 'end' ? left + width - textWidth : left;
                    const y = tag === 'textarea' ? box.y + px(cs.borderTopWidth) + px(cs.paddingTop) + line * i + (line - height) / 2 : box.y + (box.h - height) / 2;
                    node.children.push({ id: `${node.id}-value${i}`, text, ...st, x, y, w: textWidth, h: height });
                });
            }
            return node;
        }
        const before = pseudo(el, '::before', rect, cs, node.id);
        if (before) node.children.push(before);
        const clamp = +cs.webkitLineClamp || 0;
        const ellipsis = cs.textOverflow === 'ellipsis' && html.scrollWidth > html.clientWidth;
        let t = 0;
        for (const child of (el.shadowRoot ?? el).childNodes) {
            if (child.nodeType === 1) {
                const c = walk(child as Element);
                if (c) node.children.push(c);
            } else if (child.nodeType === 3 && (child as Text).data.trim() && !hidden && box.w > 1) {
                const st = textStyle(cs);
                let lines = textLines(child as Text);
                if (clamp && lines.length > clamp) {
                    lines = lines.slice(0, clamp);
                    const last = lines[clamp - 1];
                    last.text = fit(`${last.text}…`, box.w, cs);
                }
                lines.forEach((l, i) => {
                    let text = cased(l.text, cs);
                    let width = l.w;
                    if (ellipsis) {
                        width = rect.right - px(cs.paddingRight) - l.x;
                        text = fit(text, width, cs);
                    }
                    node.children.push({ id: `${node.id}-text${t}-${i}`, ...st, text, x: l.x, y: l.y, w: width, h: l.h });
                });
                t++;
            }
        }
        const after = pseudo(el, '::after', rect, cs, node.id);
        if (after) node.children.push(after);
        return node;
    };

    let atRest: Set<Element> | null = null;
    const snapshot = (selector?: string): { root: PageElement; background: string } => {
        const background = color(getComputedStyle(document.body).backgroundColor) ?? color(getComputedStyle(document.documentElement).backgroundColor) ?? (matchMedia('(prefers-color-scheme: dark)').matches ? '#111111ff' : '#ffffffff');
        if (!selector) return { root: walk(document.body)!, background };
        const target = document.querySelector(selector);
        if (!target) throw new Error(`Nothing on the page matches the selector "${selector}".`);
        atRest ??= new Set(document.body.children);
        const found = walk(target)!;
        // Menus and dialogs are mounted on the body, outside the element that opened them.
        const opened = [...document.body.children].filter((c) => !atRest!.has(c) || c.hasAttribute('data-ui-cursor')).map(walk).filter((c): c is PageElement => !!c);
        const root: PageElement = { id: 'selection', x: found.x, y: found.y, w: found.w, h: found.h, rotation: 0, opacity: 1, fill: null, radius: [0, 0, 0, 0], borders: found.borders.map(() => ({ w: 0, color: null })), shadows: [], clip: false, backdrop: 0, blur: 0, z: 0, children: [found, ...opened] };
        return { root, background };
    };

    // Every running CSS animation and transition is stopped at its start, so it can be read before it plays.
    const seen = new WeakSet<Animation>();
    const freeze = () => {
        for (const a of document.getAnimations()) {
            if (seen.has(a)) continue;
            seen.add(a);
            a.pause();
            a.currentTime = 0;
        }
    };
    const hold = () => {
        freeze();
        requestAnimationFrame(hold);
    };
    requestAnimationFrame(hold);

    const frameOf = (k: ComputedKeyframe, el: Element): PageFrame => {
        const html = el as HTMLElement;
        const width = html.offsetWidth || el.getBoundingClientRect().width;
        const height = html.offsetHeight || el.getBoundingClientRect().height;
        const out: PageFrame = { offset: k.computedOffset, easing: k.easing };
        if (k.opacity != null) out.opacity = +k.opacity;
        const amount = (v: string, of: number) => (v.endsWith('%') ? (parseFloat(v) / 100) * of : parseFloat(v) || 0);
        const transform = k.transform as string | undefined;
        if (transform !== undefined) {
            // Percentages are of the element's own box, which a bare DOMMatrix cannot know.
            const resolved = transform.replace(/translate(3d|X|Y)?\(([^()]*)\)/g, (_, kind: string | undefined, args: string) => {
                const parts = args.split(',').map((p) => p.trim());
                if (kind === 'X') return `translateX(${amount(parts[0], width)}px)`;
                if (kind === 'Y') return `translateY(${amount(parts[0], height)}px)`;
                return `translate(${amount(parts[0], width)}px, ${amount(parts[1] ?? '0', height)}px)`;
            });
            try {
                const m = new DOMMatrixReadOnly(resolved === 'none' ? undefined : resolved);
                out.x = m.e;
                out.y = m.f;
                out.scaleX = Math.hypot(m.a, m.b);
                out.scaleY = Math.hypot(m.c, m.d);
                const turn = transform.match(/rotate[Z]?\((-?[\d.]+)deg\)/);
                out.rotation = turn ? +turn[1] : (Math.atan2(m.b, m.a) * 180) / Math.PI;
            } catch { /* a transform with unresolved functions is left out */ }
        }
        const translate = k.translate as string | undefined;
        if (translate !== undefined) {
            const [x = '0', y = '0'] = translate === 'none' ? [] : translate.split(' ');
            out.x = amount(x, width);
            out.y = amount(y, height);
        }
        const scale = k.scale as string | undefined;
        if (scale !== undefined) {
            const [x = '1', y = x] = scale === 'none' ? [] : scale.split(' ');
            out.scaleX = x.endsWith('%') ? parseFloat(x) / 100 : +x;
            out.scaleY = y.endsWith('%') ? parseFloat(y) / 100 : +y;
        }
        if (k.rotate !== undefined) out.rotation = parseFloat(k.rotate as string) || 0;
        if (k.width !== undefined) out.width = parseFloat(k.width as string);
        if (k.height !== undefined) out.height = parseFloat(k.height as string);
        return out;
    };

    const animations = (): PageAnimation[] => {
        freeze();
        return document.getAnimations().flatMap((a) => {
            const effect = a.effect as KeyframeEffect | null;
            const el = effect?.target;
            if (!effect || !el) return [];
            const t = effect.getTiming();
            const transition = a as Partial<CSSTransition>;
            const keyed = a as Partial<CSSAnimation>;
            return [{
                id: idOf(el),
                property: transition.transitionProperty ?? null,
                name: keyed.animationName ?? null,
                duration: Number(t.duration) || 0,
                delay: t.delay ?? 0,
                easing: t.easing ?? 'linear',
                infinite: t.iterations === Infinity,
                alternate: String(t.direction).startsWith('alternate'),
                frames: effect.getKeyframes().map((k) => frameOf(k, el)),
            }];
        });
    };

    const finish = () => {
        for (const a of document.getAnimations()) {
            try {
                a.finish();
            } catch {
                a.currentTime = 0; // an endless one is read at its start
            }
        }
    };

    /** The viewport position of a step's target: a selector, or `text=` what it says. */
    const locate = (target: string): { x: number; y: number } | null => {
        let el: Element | null = null;
        if (target.startsWith('text=')) {
            const wanted = target.slice(5).trim().toLowerCase();
            const says = (e: Element) => [e.getAttribute('aria-label'), e.getAttribute('placeholder'), (e as HTMLElement).innerText].some((v) => v?.trim().toLowerCase() === wanted);
            const controls = [...document.querySelectorAll('button, a, input, textarea, select, label, summary, [role], [tabindex]')].filter((e) => !e.closest('[data-ui-probe]'));
            el = controls.find(says) ?? [...document.body.querySelectorAll('*')].reverse().find(says) ?? null;
        } else el = document.querySelector(target);
        if (!el) return null;
        // A hidden native input stands behind the control that is drawn (Base UI, Radix).
        if (el.getBoundingClientRect().width <= 1 && el.id) el = document.querySelector(`[data-slot][aria-labelledby], label[for="${CSS.escape(el.id)}"]`) ?? el;
        if (el.getBoundingClientRect().width <= 1 && el.previousElementSibling) el = el.previousElementSibling;
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    };

    const cursor = (x: number, y: number) => {
        let el = document.querySelector<HTMLElement>('body > [data-ui-cursor]');
        if (!el) {
            el = document.createElement('div');
            el.setAttribute('data-ui-cursor', '');
            el.style.cssText = 'position:fixed;left:0;top:0;width:20px;height:20px;z-index:2147483647;pointer-events:none';
            el.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="#111111" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round" style="display:block"><path d="M4 2 L4 20 L9 15.5 L12 22 L15.5 20.5 L12.5 14 L19 14 Z"/></svg>';
            el.style.translate = `${x}px ${y}px`;
            document.body.appendChild(el);
            el.getBoundingClientRect();
            el.style.transition = 'translate 450ms cubic-bezier(0.45, 0, 0.2, 1)';
            return;
        }
        el.style.translate = `${x}px ${y}px`;
    };

    /** Fonts the engine has no file for would lay the page out one way and render another, so they are replaced first. */
    const replaceSystemFonts = (fallback: string) => {
        const web = new Set([...document.fonts].map((f) => f.family.replace(/^["']|["']$/g, '')));
        const swaps: HTMLElement[] = [];
        for (const el of document.querySelectorAll<HTMLElement>('body, body *')) {
            const first = firstFamily(getComputedStyle(el).fontFamily);
            if (!web.has(first)) swaps.push(el);
        }
        for (const el of swaps) el.style.fontFamily = `"${fallback}"`;
    };

    w.__ui = { snapshot, animations, finish, freeze, locate, cursor, replaceSystemFonts };
}

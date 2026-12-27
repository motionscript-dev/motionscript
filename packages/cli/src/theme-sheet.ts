import type { MotionScriptServerEngine } from '@motionscript/server';
import { contrastRatio, paintColor, type Theme, type ThemeStyle, type ThemeTokens } from '@motionscript/sdk/theme';

interface Node {
    id: string;
    type: string;
    parentId: string | null;
    layerOrder: number;
    props: Record<string, unknown>;
}

/** Colours shown as chips along the bottom; a theme with more shows its first ones. */
const MAX_CHIPS = 14;
/** A theme with more styles than four rows of four gets narrower columns, so that a sample stays large enough to judge. */
const columnsFor = (styles: number) => (styles > 20 ? 6 : 4);
const MAX_TEXTS = 6;

/**
 * One frame that shows what a theme names, each thing with its id beside it: its text styles down the left, a sample
 * in each of its styles on the right, its colours along the bottom.
 */
export function specimenDocument(theme: Theme, tokens: ThemeTokens): object {
    const nodes: Node[] = [];
    const add = (id: string, type: string, props: Record<string, unknown>, parentId: string | null = '') => nodes.push({ id, type, parentId, layerOrder: nodes.length, props });
    add('', 'canvas2d', { fill: theme.roles?.background ?? theme.colors[0]?.id }, null);

    const small = theme.roles?.caption ?? theme.roles?.text;
    const readable = captionFill(theme, tokens, small);
    const note = (id: string, x: number, y: number, words: string, width = 220) => add(id, 'text', { ...(small && { variant: small }), ...(readable && { fill: readable }), fontSize: 24, text: words, x, y, width, textAlign: 'center' });

    const texts = theme.text.slice(0, MAX_TEXTS);
    let top = 450;
    for (const style of texts) {
        const size = Math.min(typeof style.fontSize === 'number' ? style.fontSize : 60, 110);
        const height = Math.max(size * 1.35, 60);
        add(`text-${style.id}`, 'text', { variant: style.id, fontSize: size, text: style.id, x: -600, y: top - height / 2, width: 560, textAlign: 'left' });
        top -= height;
    }

    const styles = theme.styles ?? [];
    const columns = columnsFor(styles.length);
    const rows = Math.max(Math.ceil(styles.length / columns), 1);
    const [cellWidth, cellHeight] = [1080 / columns, Math.min(720 / rows, 300)];
    const lens = styles.find((style) => style.id === 'stage')?.props?.lens;
    styles.forEach((style, i) => {
        const x = -275 + cellWidth * (i % columns + 0.5);
        const y = 460 - cellHeight * (Math.floor(i / columns) + 0.5) + 16;
        sample(add, style, x, y, Math.min(cellHeight - 76, 190), lens);
        note(`style-${style.id}-name`, x, y - cellHeight / 2 + 6, style.id, Math.min(cellWidth, 220));
    });

    const chips = Object.keys(tokens.colors ?? {}).filter((id) => !id.startsWith('series-')).slice(0, MAX_CHIPS);
    const step = 1720 / Math.max(chips.length, 1);
    chips.forEach((id, i) => {
        const x = -860 + step * (i + 0.5);
        add(`color-${id}`, 'rect', { x, y: -380, width: step - 16, height: 90, fill: id, stroke: { weight: 1, fill: `${theme.roles?.foreground ?? theme.roles?.text ?? id}/30` } });
        note(`color-${id}-name`, x, -455, id, step);
    });
    return { kind: 'project', formatVersion: 1, name: theme.name, fps: 30, viewport: { width: 1920, height: 1080 }, theme: tokens, tracks: [{ id: 'names', duration: 1, clip: { kind: 'still', nodes } }] };
}

/** What to draw the names in when the caption style, meant for a panel, would be lost on the background. */
function captionFill(theme: Theme, tokens: ThemeTokens, caption: string | undefined): string | undefined {
    const color = (ref: string | undefined) => (ref === undefined ? null : paintColor(ref, (tokens.colors ?? {}) as Record<string, string>));
    const ground = color(theme.roles?.background ?? theme.colors[0]?.id);
    const contrast = (ref: string | undefined) => {
        const c = color(ref);
        return c && ground ? contrastRatio(c, ground) : 0;
    };
    const own = theme.text.find((t) => t.id === caption)?.color;
    if (!ground || own === undefined || contrast(own) >= 3) return undefined;
    return [theme.text[0]?.color, '#ffffff', '#111111'].reduce((best, ref) => (contrast(ref) > contrast(best) ? ref : best));
}

/** The style on the plainest thing it suits: a stage, a solid, a line when it only draws one, else a shape. */
function sample(add: (id: string, type: string, props: Record<string, unknown>, parentId?: string | null) => void, style: ThemeStyle, x: number, y: number, size: number, stageLens: unknown): void {
    const id = `style-${style.id}`;
    const props = (style.props ?? {}) as Record<string, unknown>;
    const solid = style.id === 'solid' || style.id === 'stage' || Object.keys({ ...props, ...style.types }).some((key) => /3d$|^roughness$|^metalness$|^lights$/.test(key));
    if (solid) {
        // A material is shown on the theme's stage, and another stage with the plain solid on it.
        const isStage = style.id === 'stage' || props.lights !== undefined;
        // 4.6 m frames the ball in a 35 mm lens; a longer one stands farther off.
        const lens = isStage ? props.lens : stageLens;
        add(id, 'canvas3d', { variant: isStage ? style.id : 'stage', x, y, width: size * 1.2, height: size * 1.2, orbit: 90, elevation: 14, distance: 4.6 * (typeof lens === 'number' ? lens / 35 : 1) });
        add(`${id}-ball`, 'sphere3d', { variant: isStage ? 'solid' : style.id }, id);
    } else if (props.fill === undefined && props.finish === undefined && props.stroke !== undefined) {
        add(id, 'path', { variant: style.id, x, y, width: size * 1.2, height: size * 0.5, data: 'M -0.5 -0.5 C -0.1 -0.5 0.1 0.5 0.5 0.5' });
    } else if (style.id === 'highlight') {
        add(id, 'ellipse', { variant: style.id, x, y, width: size, height: size });
    } else {
        add(id, 'rect', { variant: style.id, x, y, width: size * 1.2, height: size * 0.8 });
    }
}

/** A document's last frame, as an image. */
export async function lastFrame(engine: MotionScriptServerEngine, document: unknown, scale: number, format: 'png' | 'jpeg'): Promise<Uint8Array> {
    return (await engine.renderImage({ document, frame: 'last', scale, format })).bytes;
}

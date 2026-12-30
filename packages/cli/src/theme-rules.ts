import { checkThemeRules, paintsOf, type Theme, type ThemeRuleFrame, type ThemeRuleNode } from '@motionscript/sdk/theme';
import type { CheckIssue } from './commands/check.js';
import { clipAt, issuePath, type DocCommand, type DocNode, type TimedClip } from './frames.js';
import type { LayoutSample } from './layout-lint.js';

interface Clip {
    at: string;
    nodes: DocNode[];
    commands: DocCommand[];
}

function clipsOf(document: unknown): Clip[] {
    const doc = document as { kind?: string; tracks?: Array<{ clip?: unknown }> } | undefined;
    const sources = doc?.kind === 'project' ? (doc.tracks ?? []).map((t, i) => ({ clip: t.clip, at: `tracks[${i}].clip` })) : [{ clip: doc, at: '' }];
    return sources.flatMap(({ clip, at }) => {
        const c = clip as { nodes?: unknown; commands?: unknown } | undefined;
        return Array.isArray(c?.nodes) ? [{ at, nodes: c.nodes as DocNode[], commands: Array.isArray(c.commands) ? c.commands as DocCommand[] : [] }] : [];
    });
}

const at = (clip: { at: string }, rest: string) => (clip.at ? `${clip.at}.${rest}` : rest);
const targets = (command: DocCommand, node: DocNode) => (command.targetId ?? '') === (node.id ?? '');

function labelOf(node: DocNode): string {
    const text = typeof node.props?.text === 'string' ? ` "${node.props.text.length > 24 ? `${node.props.text.slice(0, 24)}…` : node.props.text}"` : '';
    return `the ${node.type ?? 'node'}${node.id ? ` ${node.id}` : ''}${text}`;
}

/** A node as the theme rules read it: its words, style, family, fill and every paint its props and its commands write. */
function ruleNode(clip: Clip, node: DocNode, index: number, styled: (node: DocNode) => boolean): ThemeRuleNode {
    const ref = at(clip, `nodes[${index}]`);
    const props = node.props ?? {};
    const paints = paintsOf(props, `${ref}.props`);
    clip.commands.forEach((command, i) => {
        if (targets(command, node) && command.args) paints.push(...paintsOf(command.args, at(clip, `commands[${i}].args`)));
    });
    return {
        ref,
        label: labelOf(node),
        ...(node.type !== undefined && { type: node.type }),
        styled: styled(node),
        props,
        ...(typeof props.text === 'string' && { text: props.text }),
        ...((typeof props.variant === 'string' || props.variant === null) && { variant: props.variant }),
        ...(typeof props.fontFamily === 'string' && { fontFamily: props.fontFamily }),
        ...(typeof props.fill === 'string' && { fill: props.fill }),
        paints,
    };
}

/** The fill a node shows `seconds` into its clip: the last `fillTo` to have finished by then, else its own. */
function fillAt(clip: { commands: DocCommand[] }, node: DocNode, seconds: number): string | undefined {
    let fill = typeof node.props?.fill === 'string' ? node.props.fill : undefined;
    let when = -Infinity;
    for (const command of clip.commands) {
        if (command.type !== 'fillTo' || !targets(command, node) || typeof command.args?.fill !== 'string') continue;
        const done = (command.at ?? 0) + (command.duration ?? 0);
        if (done <= seconds + 1e-9 && done >= when) {
            fill = command.args.fill;
            when = done;
        }
    }
    return fill;
}

/** The sampled frames as the theme rules read them: each drawn node of the document, back to front, with its fill then. */
function ruleFrames(sample: LayoutSample, statics: Map<string, ThemeRuleNode>): ThemeRuleFrame[] {
    const { timeline, clips } = sample;
    return sample.frames.flatMap((frame) => {
        const clip: TimedClip | undefined = clips.find((c) => c.id === frame.trackId) ?? clipAt(clips, frame.frame);
        if (!clip) return [];
        const seconds = (frame.frame - clip.start) / timeline.fps;
        const index = new Map(clip.nodes.map((n, i) => [n.id ?? '', i]));
        const glyphs = new Map(frame.texts.map((t) => [t.path, t]));
        const root = clip.nodes.find((n) => (n.id ?? '') === '' && n.type === 'canvas2d');
        const nodes = frame.nodes.flatMap((box) => {
            const i = index.get(box.id);
            if (i === undefined || (box.id === '' && clip.nodes[i].type === 'canvas2d')) return [];
            const ref = issuePath(clip, `nodes[${i}]`);
            const fill = fillAt(clip, clip.nodes[i], seconds);
            const own = statics.get(ref);
            const paints = (own?.paints ?? []).filter((p) => p.at.startsWith(`${ref}.props`) && p.at !== `${ref}.props.fill`).map((p) => p.value);
            const text = glyphs.get(box.path);
            return [{
                ref,
                bounds: { x: box.x, y: box.y, width: box.width, height: box.height },
                opacity: box.opacity,
                ...(fill !== undefined && { fill }),
                paints: fill !== undefined ? [...paints, fill] : paints,
                ...(text && { glyphs: { x: text.x, y: text.y, width: text.width, height: text.height } }),
            }];
        });
        const background = root ? fillAt(clip, root, seconds) : undefined;
        return [{ frame: frame.frame, seconds: frame.frame / timeline.fps, width: timeline.width, height: timeline.height, ...(background !== undefined && { background }), nodes }];
    });
}

/**
 * The theme's `rules` over the document, as `check` warnings: `onlyFonts`, `noRawColors` and `textLength` from the
 * document alone, `namedStyles` too, over the node types in `styledTypes`; `maxPerFrame`, `contrast` and `safeArea` over the frames `check` measured for its layout warnings
 * (none without them, as with `--no-layout`). The evaluation is `checkThemeRules` from `@motionscript/sdk/theme`.
 */
export function themeRuleIssues(document: unknown, theme: Theme, base: Theme | undefined, sample?: LayoutSample, styledTypes: ReadonlySet<string> = new Set()): CheckIssue[] {
    const { width = Infinity, height = Infinity } = (document as { viewport?: { width?: number; height?: number } }).viewport ?? {};
    // A ground that covers the frame is the page, not something drawn on it.
    const covers = (node: DocNode) => Number(node.props?.width) >= width && Number(node.props?.height) >= height && node.type === 'rect';
    const styled = (node: DocNode) => styledTypes.has(node.type ?? '') && !covers(node);
    const nodes = clipsOf(document).flatMap((clip) => clip.nodes.map((node, i) => ruleNode(clip, node, i, styled)));
    const statics = new Map(nodes.map((n) => [n.ref, n]));
    const { issues } = checkThemeRules({
        theme,
        base,
        nodes,
        ...(sample && { frames: ruleFrames(sample, statics) }),
    });
    return issues.map((issue) => ({
        severity: 'warning',
        path: issue.path,
        message: `Theme rule ${issue.rule}: ${issue.message}`,
        ...(issue.fix && { fix: issue.fix }),
    }));
}

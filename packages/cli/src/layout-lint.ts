import type { MotionScriptServerEngine, ServerLayoutBox, ServerLayoutFrame, ServerPixelBounds, ServerTimeline } from '@motionscript/server';
import type { CheckIssue } from './commands/check.js';
import type { NamedIssue } from './shader-files.js';
import { clipAt, issuePath, secondsLabel, settleFrames, timedClips, type TimedClip } from './frames.js';

/** How far past an edge a node may reach, as a share of the frame, before it reads as cut off. */
const OFF_FRAME = 0.02;
/** How much of a 3D solid's box, a side, is taken as empty. */
const SOLID_SLACK = 0.12;
/** Text inside this share of the frame from an edge is outside the title-safe area. */
const SAFE_MARGIN = 0.05;
/** Frames measured at most, so a long project stays quick to check. */
const MAX_FRAMES = 120;
/** Seconds of stillness on a track that read as a dead stretch. */
export const DEAD_STRETCH = 2.5;
/** The last track's closing seconds: its end card, meant to hold. */
export const END_CARD = 1.5;

/** A stretch of a track where nothing moves, in frames of the whole timeline. */
export interface Hold {
    clip: TimedClip;
    from: number;
    to: number;
}

export function holdIssue({ clip, from, to }: Hold, fps: number): CheckIssue {
    return {
        severity: 'warning',
        path: clip.at.replace(/\.clip$/, ''),
        message: `From ${secondsLabel(from, fps)} to ${secondsLabel(to, fps)} (frames ${from}\u2013${to}) nothing moves on track ${clip.id}.`,
        fix: 'Give the hold one small live move (a slow drift or scale of 2\u20134 %, a pulse), start the next beat sooner, or cut the beat shorter.',
    };
}

export function deadStretches(clips: readonly TimedClip[], fps: number): CheckIssue[] {
    return commandHolds(clips, fps).map((hold) => holdIssue(hold, fps));
}

/**
 * The stretches of a composition track where nothing moves for more than 2.5 s: no command running (each pass of a
 * loop counted, an unlimited loop to the clip's end) and no video playing. The last track's final 1.5 s is its end
 * card and never counts. Blind to a component that animates by itself, and to a drift that runs under a hold: the
 * rendered check (`check --motion`) sees those.
 */
export function commandHolds(clips: readonly TimedClip[], fps: number): Hold[] {
    const holds: Hold[] = [];
    const pictures = clips.filter((c) => c.kind === 'composition' && c.end > c.start);
    const lastEnd = Math.max(...pictures.map((c) => c.end));
    for (const clip of pictures) {
        const length = (clip.end - clip.start) / fps;
        const busy: Array<[number, number]> = [];
        for (const command of clip.commands) {
            const duration = command.duration ?? 0;
            if (duration <= 0) continue;
            const at = command.at ?? 0;
            const count = command.loop?.count;
            busy.push([at, count === null ? length : at + duration * (typeof count === 'number' ? Math.max(0, Math.floor(count)) + 1 : 1)]);
        }
        for (const node of clip.nodes) {
            if (node.type === 'video') busy.push([node.startAt ?? 0, node.endAt ?? length]);
        }
        busy.sort((a, b) => a[0] - b[0]);
        const until = clip.end === lastEnd ? length - END_CARD : length;
        let still = 0;
        const hold = (from: number, to: number) => {
            if (to - from <= DEAD_STRETCH + 1e-9) return;
            holds.push({ clip, from: Math.round(clip.start + from * fps), to: Math.round(clip.start + to * fps) });
        };
        for (const [start, end] of busy) {
            if (start >= until) break;
            hold(still, start);
            still = Math.max(still, end);
        }
        hold(still, until);
    }
    return holds;
}

/** The frames `check` measures, once, for the layout warnings and the theme's rules. */
export interface LayoutSample {
    timeline: ServerTimeline;
    clips: TimedClip[];
    frames: ServerLayoutFrame[];
}

/** Where nodes sit once each command has settled, and halfway through each track (at most 120 frames). */
export async function sampleLayout(engine: MotionScriptServerEngine, document: unknown): Promise<LayoutSample> {
    const timeline = await engine.timeline({ document });
    const clips = timedClips(document, timeline);
    const wanted = new Set<number>();
    for (const clip of clips) {
        if (clip.kind === 'audio' || clip.end <= clip.start) continue;
        wanted.add(Math.floor((clip.start + clip.end - 1) / 2));
        for (const settle of settleFrames(clip, timeline.fps)) wanted.add(settle.frame);
    }
    const frames = [...wanted].sort((a, b) => a - b);
    const sampled = frames.length > MAX_FRAMES ? frames.filter((_, i) => i % Math.ceil(frames.length / MAX_FRAMES) === 0) : frames;
    return { timeline, clips, frames: await engine.layout({ document, frames: sampled }) };
}

/**
 * Over a {@link LayoutSample}: a node more than 2% off the frame, text outside the safe area (unless the theme's
 * own `safeArea` rule checks it: `safeArea: false`), text on top of text or across the edge of a large node, text
 * that overflows its own box, a track where nothing moves, and whatever a frame says it could not draw
 * as written. Warnings only, as a layout can be deliberate, but for an object that is missing from the picture.
 * What `missing` files leave undrawn is told with the file.
 */
export function layoutIssues(sample: LayoutSample, options: { safeArea?: boolean; missing?: ReadonlySet<string> } = {}): CheckIssue[] {
    const { timeline, clips, frames: measured } = sample;
    const dead = deadStretches(clips, timeline.fps);
    const { width: W, height: H, fps } = timeline;
    const found = new Map<string, CheckIssue>();
    const report = (key: string, issue: CheckIssue) => {
        if (!found.has(key)) found.set(key, issue);
    };
    for (const frame of measured) {
        const clip = clips.find((c) => c.id === frame.trackId) ?? clipAt(clips, frame.frame);
        if (!clip) continue;
        const when = `At ${secondsLabel(frame.frame, fps)} (frame ${frame.frame})`;
        const index = new Map(clip.nodes.map((n, i) => [n.id ?? '', i]));
        const byPath = new Map(frame.nodes.map((n) => [n.path, n]));
        /** The document node a drawn node belongs to: itself, or the nearest ancestor the document names (a component's own parts). */
        const ownerOf = (nodePath: string): { box: ServerLayoutBox; at: number } | null => {
            for (let p = nodePath; p !== ''; p = p.includes('.') ? p.slice(0, p.lastIndexOf('.')) : '') {
                const box = byPath.get(p);
                const at = box ? index.get(box.id) : undefined;
                if (box && at !== undefined) return { box, at };
            }
            return null;
        };
        const where = (at: number) => issuePath(clip, `nodes[${at}]`);
        const named = (at: number) => describe(clip, at);
        for (const { kind, feature, nodeId, message, lacks, file: shader } of (frame.issues ?? []) as NamedIssue[]) {
            const file = /^3d:(?:image|model|sky):(.*)$/s.exec(feature ?? '')?.[1];
            if (file !== undefined && options.missing?.has(file)) continue;
            const at = nodeId === undefined ? undefined : index.get(nodeId);
            report(shader ?? `${kind}|${feature ?? message}|${nodeId ?? clip.id}`, {
                severity: lacks === 'object' ? 'error' : 'warning',
                path: shader ?? (at === undefined ? clip.at : where(at)),
                message: `${when}${shader && at !== undefined ? `, in ${named(at)}` : ''}: ${message}`,
            });
        }

        const fullBleed = (b: ServerPixelBounds) => b.x <= 1 && b.y <= 1 && b.x + b.width >= W - 1 && b.y + b.height >= H - 1;

        // A 3D stage's box is a window onto its scene, not something drawn.
        const isStage = (at: number) => clip.nodes[at].type === 'canvas3d';
        const inStage = (at: number) => {
            for (let up = clip.nodes[at]?.parentId; up; ) {
                const parent = index.get(up);
                if (parent === undefined) return false;
                if (isStage(parent)) return true;
                up = clip.nodes[parent].parentId;
            }
            return false;
        };

        for (const box of frame.nodes) {
            const at = index.get(box.id);
            if (at === undefined || box.opacity === 0 || fullBleed(box) || isStage(at)) continue;
            const visible = box.x < W && box.y < H && box.x + box.width > 0 && box.y + box.height > 0;
            if (!visible) continue;
            const spansX = box.x <= 0 && box.x + box.width >= W;
            const spansY = box.y <= 0 && box.y + box.height >= H;
            // A solid is measured by the box round it, whose near corners show about this much larger than a ball in it.
            const slack = inStage(at) ? SOLID_SLACK : 0;
            const past = Math.max(
                spansX ? 0 : (Math.max(-box.x, box.x + box.width - W) - box.width * slack) / W,
                spansY ? 0 : (Math.max(-box.y, box.y + box.height - H) - box.height * slack) / H,
            );
            // A ground, a wall behind and a street go on past the picture.
            const stage = stageOf(clip, at);
            if (stage && (spansX || spansY || clip.nodes[at]?.type === 'plane3d')) continue;
            if (past > OFF_FRAME) {
                report(`off:${where(at)}`, {
                    severity: 'warning',
                    path: where(at),
                    message: `${when}, ${named(at)} runs ${Math.round(past * 100)}% of the frame past its edge, so part of it is cut off.`,
                    fix: stage
                        ? `Move the camera of ${stage} back (\`distance\`), aim it (\`target\`) or shorten its \`lens\`. A close look at a part is fine as it is.`
                        : `Bring it inside the ${W}×${H} frame (x and y are from the centre, y up), or make it smaller.`,
                });
            }
        }

        const texts = frame.texts
            .map((text) => ({ text, owner: ownerOf(text.path) }))
            .filter((t): t is { text: typeof t.text; owner: NonNullable<typeof t.owner> } => t.owner !== null && t.owner.box.opacity > 0 && t.text.width > 0);
        for (const { text, owner } of texts) {
            const margin = Math.min(W, H) * SAFE_MARGIN;
            const inside = text.x >= 0 && text.y >= 0 && text.x + text.width <= W && text.y + text.height <= H;
            if (options.safeArea !== false && inside && (text.x < margin || text.y < margin || text.x + text.width > W - margin || text.y + text.height > H - margin)) {
                report(`safe:${where(owner.at)}`, {
                    severity: 'warning',
                    path: where(owner.at),
                    message: `${when}, ${named(owner.at)} is within ${Math.round(margin)} px of the frame's edge, outside the title-safe area.`,
                    fix: `Keep text at least ${Math.round(margin)} px (5% of the frame) in from every edge.`,
                });
            }
            const own = byPath.get(text.path);
            const slack = (n: number) => Math.max(2, n * 0.01);
            if (own && (text.x < own.x - slack(own.width) || text.x + text.width > own.x + own.width + slack(own.width)
                || text.y < own.y - slack(own.height) || text.y + text.height > own.y + own.height + slack(own.height))) {
                report(`overflow:${where(owner.at)}`, {
                    severity: 'warning',
                    path: where(owner.at),
                    message: `${when}, the text of ${named(owner.at)} is set ${Math.round(text.width)}×${Math.round(text.height)} px but its box is ${Math.round(own.width)}×${Math.round(own.height)}, so it spills out.`,
                    fix: 'Widen or heighten the box, lower fontSize, or shorten the text.',
                });
            }
        }

        for (let i = 0; i < texts.length; i++) {
            for (let j = i + 1; j < texts.length; j++) {
                const a = texts[i], b = texts[j];
                if (a.owner.at === b.owner.at || related(a.text.path, b.text.path)) continue;
                const shared = overlap(inked(a.text), inked(b.text));
                if (shared > 0.15 * Math.min(area(inked(a.text)), area(inked(b.text)))) {
                    const [first, second] = [a.owner.at, b.owner.at].sort((x, y) => x - y);
                    report(`overlap:${first}:${second}:${clip.id}`, {
                        severity: 'warning',
                        path: where(second),
                        message: `${when}, ${named(second)} is drawn on top of ${named(first)} (${where(first)}).`,
                        fix: 'Move one of them, or show them at different times.',
                    });
                }
            }
        }

        const heroes = frame.nodes.filter((box) => {
            const at = index.get(box.id);
            if (at === undefined || box.opacity === 0 || fullBleed(box) || isStage(at)) return false;
            if (texts.some((t) => t.text.path === box.path)) return false;
            const share = area(box) / (W * H);
            return share >= 0.05 && share < 0.9;
        });
        for (const { text, owner } of texts) {
            for (const hero of heroes) {
                const heroAt = index.get(hero.id)!;
                if (heroAt === owner.at || related(text.path, hero.path)) continue;
                const ink = inked(text);
                const shared = overlap(ink, hero);
                // Inside a card is a label on it; half on and half off is a title colliding with a picture.
                if (shared > 0.1 * area(ink) && shared < 0.9 * area(ink)) {
                    report(`hero:${owner.at}:${heroAt}:${clip.id}`, {
                        severity: 'warning',
                        path: where(owner.at),
                        message: `${when}, ${named(owner.at)} lies across the edge of ${named(heroAt)} (${where(heroAt)}).`,
                        fix: 'Put the text wholly on it or wholly off it.',
                    });
                }
            }
        }
    }
    return [...found.values(), ...dead];
}

function describe(clip: TimedClip, at: number): string {
    const node = clip.nodes[at];
    const text = typeof node?.props?.text === 'string' ? ` "${node.props.text.length > 24 ? `${node.props.text.slice(0, 24)}…` : node.props.text}"` : '';
    return `the ${node?.type ?? 'node'}${node?.id ? ` ${node.id}` : ''}${text}`;
}

/** The 3D stage a node stands in, by its id. */
function stageOf(clip: TimedClip, at: number): string | null {
    const seen = new Set<string>();
    for (let id = clip.nodes[at]?.parentId; id && !seen.has(id); id = clip.nodes.find((n) => n.id === id)?.parentId) {
        seen.add(id);
        if (clip.nodes.find((n) => n.id === id)?.type === 'canvas3d') return id;
    }
    return null;
}

/** One inside the other in the tree: a caption inside its card is placed there on purpose. */
function related(a: string, b: string): boolean {
    return a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
}

/** A text's line boxes carry the line height's leading above and below the glyphs; trim it so stacked lines don't touch. */
function inked(text: ServerPixelBounds & { lines: number }): ServerPixelBounds {
    const trim = (text.height / Math.max(1, text.lines)) * 0.12;
    return { x: text.x, y: text.y + trim, width: text.width, height: Math.max(0, text.height - 2 * trim) };
}

function area(b: ServerPixelBounds): number {
    return Math.max(0, b.width) * Math.max(0, b.height);
}

function overlap(a: ServerPixelBounds, b: ServerPixelBounds): number {
    const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
    return w > 0 && h > 0 ? w * h : 0;
}

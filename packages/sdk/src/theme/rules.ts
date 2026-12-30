import type { NormalizedColor } from "@motionscript/core/sdk";
import { compileTheme } from "./compile";
import { mergeTheme } from "./merge";
import { colorDistance, composite, contrastRatio, paintColor, paintRef } from "./paint";
import { THEME_RULE_KINDS, type Theme, type ThemeRule, type ThemeRuleKind } from "./types";

/** A box in output pixels, origin top left, y down. */
export interface ThemeRuleBounds {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** A document node as written: what the rules that read the document alone need. */
export interface ThemeRuleNode {
    /** Where the node is in the document (`tracks[0].clip.nodes[3]`). Issues point at it or below it (`….props.fontFamily`), and frames name the node by it. */
    ref: string;
    /** How a message names it (`the text title "Q3 revenue"`); `ref` when left out. */
    label?: string;
    /** A text's words. A node with `text` is a text. */
    text?: string;
    /** Its text style (`variant`); none is the style `roles.text` names. */
    variant?: string | null;
    /** Its node type, for `namedStyles`. */
    type?: string;
    /** Whether the theme's styles are for it: a shape, a stage, a solid or a component; not a text, a group or a sound. */
    styled?: boolean;
    /** Its props as written, for `namedStyles`. */
    props?: Readonly<Record<string, unknown>>;
    /** A family set on the node itself. */
    fontFamily?: string;
    /** Its fill as written (a text's colour); a string colour only. */
    fill?: string;
    /** Every paint the node and the commands on it write, as written, each at its own document path. {@link paintsOf} collects them from props. */
    paints?: Array<{ at: string; value: string }>;
}

/** A node as drawn at one frame. */
export interface ThemeRuleFrameNode {
    ref: string;
    bounds: ThemeRuleBounds;
    /** Its opacity as drawn, ancestors included. */
    opacity: number;
    /** Its fill at this frame, as written; the {@link ThemeRuleNode}'s when left out. What sits on it reads it as its ground. */
    fill?: string;
    /** Every paint in effect at this frame, as written; the {@link ThemeRuleNode}'s when left out. */
    paints?: string[];
    /** Where a text's glyphs are set, when tighter than `bounds`. */
    glyphs?: ThemeRuleBounds;
}

/** One sampled frame: the nodes drawn, back to front. */
export interface ThemeRuleFrame {
    frame: number;
    /** For messages; `frame` alone when left out. */
    seconds?: number;
    width: number;
    height: number;
    /** The scene's ground (the root's fill), as written; the colour `roles.background` names when left out. */
    background?: string;
    nodes: ThemeRuleFrameNode[];
}

export interface ThemeRulesInput {
    theme: Theme;
    /** The theme `theme.extends` names. */
    base?: Theme;
    nodes: readonly ThemeRuleNode[];
    /** Sampled frames, for `maxPerFrame`, `contrast` and `safeArea`; those rules are skipped with a note without them. */
    frames?: readonly ThemeRuleFrame[];
}

export interface ThemeRuleIssue {
    severity: "warning";
    rule: ThemeRuleKind;
    /** The rule's index in the merged theme's `rules`. */
    ruleIndex: number;
    path: string;
    message: string;
    fix?: string;
    /** The first sampled frame it was seen at, for the rules that sample frames. */
    frame?: number;
}

export interface ThemeRulesResult {
    issues: ThemeRuleIssue[];
    /** What was not checked and why: a rule kind this format does not know, a frame rule with no frames, a theme that cannot compile. */
    notes: string[];
}

interface Ctx {
    theme: Theme;
    rule: ThemeRule;
    index: number;
    input: ThemeRulesInput;
    nodes: Map<string, ThemeRuleNode>;
    /** The theme's compiled colours. */
    colors: Record<string, string>;
    report: (key: string, issue: Omit<ThemeRuleIssue, "severity" | "rule" | "ruleIndex">) => void;
}

/** Props that are the theme's to decide: a node setting one by hand has left the look. */
const LOOK_KEYS = [
    "cornerRadius", "cornerStyle", "shadow", "effects", "finish", "lighting", "shading", "roughness", "metalness", "material", "surface",
    "lights", "environment", "tone", "post",
] as const;

const FRAME_RULES = new Set<ThemeRuleKind>(["maxPerFrame", "contrast", "safeArea"]);
const DEFAULT_TOLERANCE = 0.05;

/**
 * A theme's `rules` over a document: warnings, never a reason to refuse a render. Pure and host-neutral: the host
 * passes the document's nodes as written and, for `maxPerFrame`, `contrast` and `safeArea`, the nodes it drew at
 * the frames it sampled. Each issue carries a `fix`. A rule kind this format does not know is skipped with a note.
 */
export function checkThemeRules(input: ThemeRulesInput): ThemeRulesResult {
    const { theme, base } = input;
    const merged = base ? mergeTheme(base, theme) : theme;
    const issues: ThemeRuleIssue[] = [];
    const notes: string[] = [];
    const rules = merged.rules ?? [];
    if (rules.length === 0) return { issues, notes };

    let colors: Record<string, string>;
    try {
        colors = compileTheme(theme, { base }).colors as Record<string, string>;
    } catch (err) {
        return { issues, notes: [`The theme cannot compile, so its rules were not checked: ${(err as Error).message}`] };
    }
    const nodes = new Map(input.nodes.map((n) => [n.ref, n]));
    const seen = new Set<string>();

    rules.forEach((rule, index) => {
        const kind = (rule as { kind?: unknown })?.kind;
        if (typeof kind !== "string" || !(THEME_RULE_KINDS as readonly string[]).includes(kind)) {
            notes.push(`rules[${index}]: ${JSON.stringify(kind)} is not a rule kind this format knows; it was skipped.`);
            return;
        }
        if (FRAME_RULES.has(rule.kind) && !input.frames?.length) {
            notes.push(`rules[${index}]: ${rule.kind} reads sampled frames, and none were given; it was not checked.`);
            return;
        }
        const ctx: Ctx = {
            theme: merged, rule, index, input, nodes, colors,
            report: (key, issue) => {
                const id = `${index}\n${key}`;
                if (seen.has(id)) return;
                seen.add(id);
                issues.push({ severity: "warning", rule: rule.kind, ruleIndex: index, ...issue });
            },
        };
        (RULES[rule.kind] as (ctx: Ctx, rule: ThemeRule) => void)(ctx, rule);
    });
    return { issues, notes };
}

type RuleOf<K extends ThemeRuleKind> = Extract<ThemeRule, { kind: K }>;

const RULES: { [K in ThemeRuleKind]: (ctx: Ctx, rule: RuleOf<K>) => void } = {
    maxPerFrame(ctx, rule) {
        const colors = ctx.colors;
        const target = paintColor(rule.color, colors);
        if (!target) return;
        for (const frame of ctx.input.frames!) {
            const painting = frame.nodes.filter((drawn) => visible(drawn, frame) && paintsOfDrawn(ctx, drawn).some((p) => sameColor(paintColor(p, colors), target)));
            if (painting.length <= rule.max) continue;
            const refs = painting.map((d) => d.ref);
            ctx.report(refs.join("\n"), {
                path: refs[rule.max],
                frame: frame.frame,
                message: `${when(frame)}, ${painting.length} nodes paint with "${rule.color}" (${refs.map((r) => label(ctx, r)).join(", ")}); the theme allows ${rule.max}.`,
                fix: `Paint all but ${rule.max === 1 ? "one" : rule.max} of them in another theme colour, or show them at different times.`,
            });
        }
    },

    onlyFonts(ctx) {
        const allowed = new Set((ctx.theme.fonts ?? []).flatMap((f) => [f.family, f.fallback]).filter((f): f is string => !!f).map((f) => f.toLowerCase()));
        const families = [...new Set((ctx.theme.fonts ?? []).map((f) => f.family))];
        for (const node of ctx.input.nodes) {
            if (node.fontFamily === undefined || allowed.has(node.fontFamily.toLowerCase())) continue;
            ctx.report(node.ref, {
                path: `${node.ref}.props.fontFamily`,
                message: `${cap(label(ctx, node.ref))} is set in "${node.fontFamily}", which is not one of the theme's fonts.`,
                fix: `Drop fontFamily and name a text style ("variant": "${ctx.theme.roles?.text ?? ctx.theme.text[0]?.id ?? "body"}"), or use one of ${families.map((f) => `"${f}"`).join(", ")}.`,
            });
        }
    },

    noRawColors(ctx, rule) {
        const colors = ctx.colors;
        const ids = new Set(Object.keys(colors));
        const tolerance = rule.tolerance ?? DEFAULT_TOLERANCE;
        for (const node of ctx.input.nodes) {
            for (const paint of node.paints ?? []) {
                const ref = paintRef(paint.value, ids);
                if (!ref || ref.token !== undefined) continue;
                const literal = paintColor(ref.literal!, {});
                if (!literal || literal[3] === 0) continue;
                const nearest = nearestColor(literal, colors);
                const suffix = literal[3] < 1 ? `/${Math.round(literal[3] * 100)}` : "";
                ctx.report(paint.at, {
                    path: paint.at,
                    message: `${cap(label(ctx, node.ref))} paints with the literal ${paint.value.trim()}, not a theme colour.`,
                    fix: nearest && nearest.distance <= tolerance
                        ? `Use "${nearest.id}${suffix}", the theme colour it matches.`
                        : `Name a theme colour (${[...ids].filter((id) => !/^series-\d+$/.test(id)).map((id) => `"${id}"`).join(", ")})${nearest ? `; the nearest, "${nearest.id}", is ${nearest.distance.toFixed(2)} away` : ""}.`,
                });
            }
        }
    },

    contrast(ctx, rule) {
        const styles = new Set(rule.text);
        // A text is read once it is in: halfway through a fade it is meant to be faint.
        const settled = new Map<string, number>();
        for (const { nodes } of ctx.input.frames!) for (const { ref, opacity } of nodes) settled.set(ref, Math.max(settled.get(ref) ?? 0, opacity));
        for (const frame of ctx.input.frames!) {
            frame.nodes.forEach((drawn, i) => {
                if (drawn.opacity < settled.get(drawn.ref)! - 0.01) return;
                const node = ctx.nodes.get(drawn.ref);
                if (node?.text === undefined || !visible(drawn, frame)) return;
                const style = node.variant ?? ctx.theme.roles?.text;
                if (style === undefined || !styles.has(style)) return;
                const box = drawn.glyphs ?? drawn.bounds;
                const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
                const colors = ctx.colors;
                const ground = groundAt(ctx, frame, i, centre, colors);
                const paint = drawn.fill ?? node.fill ?? textColorOf(ctx, style);
                const ink = paint === undefined ? null : paintColor(paint, colors);
                if (!ground || !ink) return;
                const seen = composite([ink[0], ink[1], ink[2], ink[3] * drawn.opacity], ground);
                const ratio = contrastRatio(seen, ground);
                if (ratio >= rule.min) return;
                const better = Object.entries(colors)
                    .map(([id, value]) => ({ id, ratio: contrastRatioOf(value, ground) }))
                    .filter((c) => c.ratio >= rule.min && !/^series-\d+$/.test(c.id))
                    .sort((a, b) => b.ratio - a.ratio)[0];
                ctx.report(drawn.ref, {
                    path: drawn.ref,
                    frame: frame.frame,
                    message: `${when(frame)}, ${label(ctx, drawn.ref)} (${style}) reaches ${ratio.toFixed(2)}:1 against its ground; the theme asks for ${rule.min}:1.`,
                    fix: better ? `Set it in "${better.id}" (${better.ratio.toFixed(1)}:1 on this ground), or put it on another ground.` : "Put it on another ground: no theme colour reaches that contrast on this one.",
                });
            });
        }
    },

    safeArea(ctx, rule) {
        const colors = ctx.colors;
        const accent = ctx.theme.roles?.accent;
        const accentColor = accent === undefined ? null : paintColor(accent, colors);
        for (const frame of ctx.input.frames!) {
            const mx = rule.inset * frame.width;
            const my = rule.inset * frame.height;
            for (const drawn of frame.nodes) {
                const node = ctx.nodes.get(drawn.ref);
                const isText = node?.text !== undefined;
                const isAccent = !!accentColor && paintsOfDrawn(ctx, drawn).some((p) => sameColor(paintColor(p, colors), accentColor));
                if ((!isText && !isAccent) || !visible(drawn, frame)) continue;
                const b = isText ? drawn.glyphs ?? drawn.bounds : drawn.bounds;
                const bleeds = b.x <= 0 && b.y <= 0 && b.x + b.width >= frame.width && b.y + b.height >= frame.height;
                if (bleeds) continue;
                if (b.x >= mx && b.y >= my && b.x + b.width <= frame.width - mx && b.y + b.height <= frame.height - my) continue;
                ctx.report(drawn.ref, {
                    path: drawn.ref,
                    frame: frame.frame,
                    message: `${when(frame)}, ${label(ctx, drawn.ref)}${isText ? "" : ` (the accent, "${accent}")`} crosses the theme's safe area, ${Math.round(rule.inset * 100)}% in from the frame's edges.`,
                    fix: `Keep it at least ${Math.round(mx)} px from the left and right and ${Math.round(my)} px from the top and bottom.`,
                });
            }
        }
    },

    namedStyles(ctx) {
        const styles = new Map((ctx.theme.styles ?? []).map((s) => [s.id, s]));
        if (styles.size === 0) return;
        const weights = new Set(collectWeights([...styles.values()].map((s) => [s.props, s.types])));
        const names = [...styles.keys()].map((id) => `"${id}"`).join(", ");
        for (const node of ctx.input.nodes) {
            if (!node.styled || node.variant === null) continue;
            const style = node.variant === undefined ? undefined : styles.get(node.variant);
            if (!style) {
                const start = node.type === undefined ? undefined : ctx.theme.components?.[node.type];
                ctx.report(node.ref, {
                    path: `${node.ref}.props.variant`,
                    message: node.variant === undefined ? `${cap(label(ctx, node.ref))} names none of the theme's styles.` : `${cap(label(ctx, node.ref))} names the style "${node.variant}", which the theme has not.`,
                    fix: start && styles.has(start) ? `Set "variant": "${start}".` : `Set "variant" to one of ${names}, or to null for a node meant to have no style.`,
                });
                continue;
            }
            const own = { ...style.props, ...(node.type === undefined ? undefined : style.types?.[node.type]) };
            const raw = LOOK_KEYS.filter((key) => node.props?.[key] !== undefined && !(key === "cornerRadius" && node.type?.endsWith("3d")) && JSON.stringify(node.props[key]) !== JSON.stringify(own[key]));
            for (const weight of collectWeights(node.props?.stroke)) {
                if (weight === 0 || weights.has(weight)) continue;
                ctx.report(`${node.ref}\nweight`, {
                    path: `${node.ref}.props.stroke`,
                    message: `${cap(label(ctx, node.ref))} draws a line ${weight} px wide, a weight the theme doesn't use.`,
                    fix: `Name a style for its line, or use one of the theme's weights (${[...weights].sort((a, b) => a - b).join(", ")}).`,
                });
            }
            if (raw.length === 0) continue;
            ctx.report(`${node.ref}\nraw`, {
                path: `${node.ref}.props.${raw[0]}`,
                message: `${cap(label(ctx, node.ref))} sets its own ${raw.join(", ")} over the style "${style.id}".`,
                fix: `Drop ${raw.length === 1 ? "it" : "them"} and let "${style.id}" decide, or name another style (${names}).`,
            });
        }
    },

    textLength(ctx, rule) {
        for (const node of ctx.input.nodes) {
            if (node.text === undefined || (node.variant ?? ctx.theme.roles?.text) !== rule.style) continue;
            const words = node.text.trim().split(/\s+/).filter(Boolean).length;
            if (words <= rule.maxWords) continue;
            ctx.report(node.ref, {
                path: `${node.ref}.props.text`,
                message: `${cap(label(ctx, node.ref))} has ${words} words; a "${rule.style}" text has at most ${rule.maxWords}.`,
                fix: `Cut it to ${rule.maxWords} words or fewer, or set the rest in another style.`,
            });
        }
    },
};

/** Every line weight in a value: a stroke's, a list of them, or those inside a style's props. */
function collectWeights(value: unknown): number[] {
    if (Array.isArray(value)) return value.flatMap(collectWeights);
    if (value === null || typeof value !== "object") return [];
    return Object.entries(value).flatMap(([key, inner]) => (key === "weight" && typeof inner === "number" ? [inner] : collectWeights(inner)));
}

function label(ctx: Ctx, ref: string): string {
    return ctx.nodes.get(ref)?.label ?? ref;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function when(frame: ThemeRuleFrame): string {
    return frame.seconds === undefined ? `At frame ${frame.frame}` : `At ${frame.seconds.toFixed(2)}s (frame ${frame.frame})`;
}

function visible(drawn: ThemeRuleFrameNode, frame: ThemeRuleFrame): boolean {
    const b = drawn.bounds;
    return drawn.opacity > 0 && b.width > 0 && b.height > 0 && b.x < frame.width && b.y < frame.height && b.x + b.width > 0 && b.y + b.height > 0;
}

/** What a drawn node paints with at its frame: its paints, and a text's colour. */
function paintsOfDrawn(ctx: Ctx, drawn: ThemeRuleFrameNode): string[] {
    const node = ctx.nodes.get(drawn.ref);
    const paints = drawn.paints ?? (node?.paints ?? []).map((p) => p.value);
    const own = drawn.fill ?? node?.fill;
    const out = own !== undefined && !paints.includes(own) ? [...paints, own] : [...paints];
    if (node?.text !== undefined && own === undefined) {
        const color = textColorOf(ctx, node.variant ?? ctx.theme.roles?.text);
        if (color !== undefined) out.push(color);
    }
    return out;
}

function textColorOf(ctx: Ctx, style: string | undefined): string | undefined {
    const find = (id: string | undefined) => (id === undefined ? undefined : ctx.theme.text.find((t) => t.id === id));
    return find(style)?.color ?? find(ctx.theme.roles?.text)?.color ?? ctx.theme.roles?.foreground;
}

/** The colour a node's named style, or the style its type starts from, gives it at `point`. Nothing for a solid: that is lit, and rarely fills its box. */
function styleFillAt(ctx: Ctx, node: ThemeRuleNode | undefined, box: { x: number; y: number; width: number; height: number }, point: { x: number; y: number }): string | undefined {
    if (!node?.styled || node.variant === null || node.type?.endsWith("3d")) return undefined;
    const id = node.variant ?? (node.type === undefined ? undefined : ctx.theme.components?.[node.type]);
    const style = ctx.theme.styles?.find((s) => s.id === id);
    const fill = (node.type === undefined ? undefined : style?.types?.[node.type]?.fill) ?? style?.props?.fill;
    if (typeof fill === "string") return fill;
    const { type, colors, stops, start = { x: -1, y: 1 }, end = { x: 1, y: -1 } } = (fill ?? {}) as { type?: string; colors?: unknown[]; stops?: number[]; start?: { x: number; y: number }; end?: { x: number; y: number } };
    if (type !== "linear-gradient" || !colors?.length || !colors.every((c) => typeof c === "string")) return undefined;
    // Gradient points run -1 to 1 from the centre with y up; boxes are measured from the top.
    const [x, y] = [(2 * (point.x - box.x)) / box.width - 1, 1 - (2 * (point.y - box.y)) / box.height];
    const [dx, dy] = [end.x - start.x, end.y - start.y];
    const at = ((x - start.x) * dx + (y - start.y) * dy) / (dx * dx + dy * dy || 1);
    const distance = (i: number) => Math.abs((stops?.[i] ?? i / Math.max(1, colors.length - 1)) - at);
    return (colors as string[]).reduce((best, color, i) => (distance(i) < distance(best.i) ? { color, i } : best), { color: colors[0] as string, i: 0 }).color;
}

function sameColor(a: NormalizedColor | null, b: NormalizedColor): boolean {
    return !!a && a[3] > 0 && colorDistance(a, b) < 1e-3;
}

function contrastRatioOf(value: string, ground: NormalizedColor): number {
    const color = paintColor(value, {});
    return color ? contrastRatio(composite(color, ground), ground) : 0;
}

function nearestColor(color: NormalizedColor, colors: Record<string, string>): { id: string; distance: number } | undefined {
    let best: { id: string; distance: number } | undefined;
    for (const [id, value] of Object.entries(colors)) {
        if (/^series-\d+$/.test(id)) continue;
        const parsed = paintColor(value, {});
        if (!parsed) continue;
        const distance = colorDistance(color, parsed);
        if (!best || distance < best.distance) best = { id, distance };
    }
    return best;
}

/**
 * The colour under `point` behind the node at `index`: the scene's ground, with each non-text node drawn before it
 * that covers the point laid over it in paint order. `null` without a ground to start from.
 */
function groundAt(ctx: Ctx, frame: ThemeRuleFrame, index: number, point: { x: number; y: number }, colors: Record<string, string>): NormalizedColor | null {
    const start = frame.background ?? ctx.theme.roles?.background;
    let ground = start === undefined ? null : paintColor(start, colors);
    if (!ground) return null;
    ground = composite(ground, [1, 1, 1, 1]);
    for (let i = 0; i < index; i++) {
        const under = frame.nodes[i];
        const node = ctx.nodes.get(under.ref);
        const b = under.bounds;
        if (node?.text !== undefined || under.opacity <= 0) continue;
        if (point.x < b.x || point.y < b.y || point.x > b.x + b.width || point.y > b.y + b.height) continue;
        const fill = under.fill ?? node?.fill ?? styleFillAt(ctx, node, b, point);
        const color = fill === undefined ? null : paintColor(fill, colors);
        if (color) ground = composite([color[0], color[1], color[2], color[3] * under.opacity], ground);
    }
    return ground;
}

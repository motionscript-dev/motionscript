import { lerpColor3D, resolveColor3D } from "@/attributes/render3d/orbit";
import type { Color } from "@/attributes/shape/fill/color/parser";
import { lerpUniformRecord, normalizeUniforms, type ShaderUniformRecord } from "@/attributes/shape/shaders/uniforms";
import type { Type } from "@/components/factory/api";
import { Types } from "@/components/factory/types";
import { hasSource, shaderOptions, type StageShader3D } from "@/components/modules/shader3d";
import { optionalColor, optionalNumber } from "@/components/modules/three-entries";
import { readsMotion3D, shaderSource3D } from "@/render3d/shader";
import type { PostEffect3D } from "@/render3d/scene-settings";
import { fitting3D } from "@/render3d/fits3d";
import { STAGE_FIELD_FITS, STAGE_POST_FIELDS, STAGE_POST_TYPES } from "./stage-kinds3d";

/** A 3D stage's post passes as one entry: a list of differently shaped items, run in the order given. */

export type PostEntryValue3D = PostEffect3D | readonly PostEffect3D[] | undefined;
export type PostType3D = "bloom" | "outline" | "ssr" | "shader";

export { STAGE_POST_TYPES } from "./stage-kinds3d";

/** What each pass does when it says nothing else: the renderer's own values. A length left out follows the scene's size. */
export const STAGE_POST_DEFAULTS = {
    bloom: { type: "bloom", threshold: 1, strength: 0.6, radius: 0.6 },
    outline: { type: "outline", color: "#000000", weight: 2 },
    ssr: { type: "ssr", strength: 1 },
    shader: { type: "shader" },
} as const;

export function postList(post: PostEntryValue3D): readonly PostEffect3D[] {
    return post === undefined || post === null ? [] : Array.isArray(post) ? (post as readonly PostEffect3D[]) : [post as PostEffect3D];
}

type Bag = Record<string, unknown>;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** How much of a pass there is: what one fades in by. A pass with none swaps. */
const AMOUNT: Partial<Record<string, string>> = { bloom: "strength", outline: "weight", ssr: "strength" };

type Outline3D = Extract<PostEffect3D, { type: "outline" }>;
const LINES = ["edge", "crease"] as const;

/** The kinds of line `pass` names, with what each takes from it. */
function linesOf(pass: Outline3D): Partial<Record<(typeof LINES)[number], { color: Color; weight: number }>> {
    const { color = STAGE_POST_DEFAULTS.outline.color, weight = STAGE_POST_DEFAULTS.outline.weight } = pass;
    const named = LINES.filter((kind) => pass[kind]);
    return Object.fromEntries((named.length ? named : (["edge"] as const)).map((kind) => [kind, { color, weight, ...pass[kind] }]));
}

/** Kind by kind: one only an end draws grows from nothing. */
function lerpLines(from: Outline3D, to: Outline3D, t: number): Partial<Outline3D> {
    const a = linesOf(from), b = linesOf(to);
    return Object.fromEntries(LINES.flatMap((kind) => {
        const x = a[kind] ?? { ...b[kind]!, weight: 0 }, y = b[kind] ?? { ...x, weight: 0 };
        return a[kind] || b[kind] ? [[kind, { weight: mix(x.weight, y.weight, t), color: lerpColor3D(resolveColor3D(x.color), resolveColor3D(y.color), t) }]] : [];
    }));
}

function without(pass: PostEffect3D): PostEffect3D {
    if (pass.type === "outline") return { ...pass, weight: 0, ...Object.fromEntries(LINES.filter((kind) => pass[kind]).map((kind) => [kind, { ...pass[kind], weight: 0 }])) };
    const amount = AMOUNT[pass.type];
    return amount ? ({ ...pass, [amount]: 0 } as PostEffect3D) : pass;
}

function lerpPass(from: PostEffect3D, to: PostEffect3D, t: number): PostEffect3D {
    if (from.type !== to.type) return t < 1 ? from : to;
    const base = (STAGE_POST_DEFAULTS as Record<string, Bag>)[to.type] ?? {};
    const a = { ...base, ...from } as Bag;
    const b = { ...base, ...to } as Bag;
    if (to.type === "shader") {
        if (a.source !== b.source) return t < 1 ? from : to;
        return { ...to, uniforms: lerpUniformRecord(normalizeUniforms((a.uniforms ?? {}) as ShaderUniformRecord), normalizeUniforms((b.uniforms ?? {}) as ShaderUniformRecord), t) } as PostEffect3D;
    }
    const out: Bag = { ...to };
    for (const key of Object.keys(b)) {
        const x = a[key], y = b[key];
        if (typeof x === "number" && typeof y === "number") out[key] = mix(x, y, t);
        else if (key === "color" && x !== undefined) out[key] = lerpColor3D(resolveColor3D(x as Color), resolveColor3D(y as Color), t);
    }
    if (from.type === "outline" && to.type === "outline" && LINES.some((kind) => from[kind] || to[kind])) Object.assign(out, lerpLines(from, to, t));
    return out as unknown as PostEffect3D;
}

/** Pass by pass: one only an end has fades in or out by its amount. */
function lerpPost(from: PostEntryValue3D, to: PostEntryValue3D, t: number): PostEntryValue3D {
    if (t >= 1) return to;
    const a = postList(from);
    const b = postList(to);
    const out: PostEffect3D[] = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const x = a[i], y = b[i];
        out.push(x && y ? lerpPass(x, y, t) : x ? lerpPass(x, without(x), t) : lerpPass(without(y), y, t));
    }
    return out;
}

/** A wrong value of a pass is its default, and what is no pass is left out. */
function resolvePost(post: PostEntryValue3D): PostEntryValue3D {
    const passes = postList(post).filter((pass) => typeof pass === "object" && pass !== null).map((pass) => fitting3D(STAGE_FIELD_FITS, pass));
    readsMotion3D(passes);
    return Array.isArray(post) ? passes : passes[0];
}

/** The `post` entry: no passes by default. */
export function postEntry(): Type<PostEntryValue3D> {
    return Types.custom<PostEntryValue3D>(undefined, { resolve: resolvePost, lerp: lerpPost, kind: "post3d" });
}

/** Pass `pass` of the list, its own fields moving from where they stand. */
export const postTo = {
    args: {
        pass: Types.number(0, { min: 0, step: 1 }),
        strength: optionalNumber({ min: 0, step: 0.05 }),
        radius: optionalNumber({ min: 0, step: 0.05 }),
        threshold: optionalNumber({ min: 0, step: 0.05 }),
        weight: optionalNumber({ min: 0, step: 0.5 }),
        thickness: optionalNumber({ min: 0, step: 0.5 }),
        reach: optionalNumber({ min: 0, step: 0.5 }),
        color: optionalColor(),
    },
} as const;

const FIELDS: Readonly<Record<string, readonly string[]>> = { ...STAGE_POST_FIELDS, shader: [] };

/** The list with pass `index` moved toward `fields` by `t`; fields its kind does not have stay. */
export function postToFrame(post: PostEntryValue3D, index: number, fields: Readonly<Bag>, t: number): PostEntryValue3D {
    const list = postList(post);
    const i = Math.round(index);
    const from = list[i];
    if (!from) return post;
    const given = Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== undefined && FIELDS[from.type]?.includes(key)));
    return list.map((pass, at) => (at === i ? lerpPass(from, { ...from, ...given } as PostEffect3D, t) : pass));
}

/** The passes as the scene records them: a document's shader pass given the form a builder makes. */
export function postData(post: PostEntryValue3D): PostEffect3D[] {
    return postList(post).flatMap((pass): PostEffect3D[] => {
        if (!STAGE_POST_TYPES.includes(pass.type)) return [];
        if (pass.type !== "shader") return [pass];
        if ("contract" in pass && !Array.isArray(pass.textures)) return [pass];
        const shader = pass as unknown as StageShader3D;
        return hasSource(shader) ? [{ type: "shader", ...shaderSource3D("post", shader.source, shaderOptions(shader)) }] : [];
    });
}

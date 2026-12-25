import type { FinishResolved } from "@/attributes/shape/finish/finish";
import { FINISH_LIBRARY } from "@/attributes/shape/finish/finish";
import type { Geometry3D } from "./geometry";
import type { Material3D } from "./material";
import { shaderSource3D } from "./shader";
import { Solid } from "./solid/solid";
import { stageHeight } from "./stage";

/** Lays the colour on flat. A kit draws its own shader in it when the finish asked for does not compile. */
export const PLAIN_FINISH: Pick<FinishResolved, "source"> = { source: "fn finish(f: Finish) -> vec4f { return vec4f(f.color, 1.0); }" };

/** The uniforms {@link finishWgsl} reads: fields for a kit's own `struct Params`. */
export const FINISH_PARAMS = "fxInk: vec4f, fxPaper: vec4f, fxStage: f32, fxSize: f32, fxStrength: f32";

const MEASURE = `
/** The mesh's own units one picture pixel covers at a world point. */
fn finish_px(world: vec3f) -> f32 {
    let right = billboard(vec3f(1.0, 0.0, 0.0), vec3f(0.0), 1.0);
    let step = 0.01 * max(distance(camera_position(), world), 0.01);
    let shown = abs(to_screen(world + right * step).x - to_screen(world).x) * viewport().x;
    let unit = length(to_world(vec3f(1.0, 0.0, 0.0)) - to_world(vec3f(0.0)));
    return step / max(shown, 1e-4) * viewport().y / u.fxStage / max(unit, 1e-6);
}
`;

/**
 * `finished_at` is the whole of it; `finished` is what a component shading its own surface calls. The rim of a round
 * form is found from how fast its normal turns away, so any mesh has one without being told its shape. `finished_spread`
 * is told what one pixel covers, for ground seen at a slant: its lines keep apart along the way it runs off.
 */
const SHADING = `
fn finished_spread(color: vec3f, normal: vec3f, buried: f32, flat_edge: f32, px: f32, in: SurfaceIn) -> vec4f {
    let n = normalize(normal);
    let ndv = clamp(dot(n, normalize(in.view)), 0.0, 1.0);
    let turning = fwidth(ndv * ndv);
    let bend = fwidth(n);
    let per_px = u.fxStage / max(viewport().y, 1.0);
    let sun = main_light(in);
    let facing = dot(n, sun.direction);
    var f: Finish;
    f.color = to_srgb(max(color, vec3f(0.0)));
    f.ink = u.fxInk.rgb;
    f.paper = u.fxPaper.rgb;
    f.light = clamp(select(facing, min(facing, mix(-0.35, facing, sun.shadow)), facing > -0.35) - buried * 0.55, -1.0, 1.0);
    f.facing = ndv;
    f.edge = min(select(1e4, ndv * ndv / max(turning, 1e-9) * per_px, turning > 1e-6), flat_edge);
    f.at = in.local;
    f.normal = normalize(to_local(in.world + n) - to_local(in.world));
    f.px = px;
    f.page = in.pixel * per_px;
    f.soft = 0.5 * per_px;
    f.size = u.fxSize;
    f.strength = u.fxStrength;
    f.time = in.time;
    f.solid = 1.0;
    f.plane = step(bend.x + bend.y + bend.z, 1e-4);
    let o = finish(f);
    return vec4f(to_linear(clamp(o.rgb, vec3f(0.0), vec3f(1.0))), clamp(o.a, 0.0, 1.0));
}
fn finished_at(color: vec3f, normal: vec3f, buried: f32, flat_edge: f32, in: SurfaceIn) -> vec4f {
    return finished_spread(color, normal, buried, flat_edge, finish_px(in.world), in);
}
/** \`color\` (linear) under the scene's main light, in the finish; \`buried\` is how little of any light reaches it, 0 to 1. */
fn finished(color: vec3f, normal: vec3f, buried: f32, in: SurfaceIn) -> vec4f {
    return finished_at(color, normal, buried, 1e4, in);
}
`;

const chunks = new Map<string, string>();

/**
 * WGSL for a component that shades its own mesh: the finish, `finish_px(world)` and
 * `finished(color, normal, buried, in)`. Its `struct Params` holds {@link FINISH_PARAMS}, set from
 * {@link finishUniforms}.
 */
export function finishWgsl(finish: Pick<FinishResolved, "source">): string {
    let chunk = chunks.get(finish.source);
    if (!chunk) chunks.set(finish.source, chunk = `${finish.source}\n${FINISH_LIBRARY}${MEASURE}\n${SHADING}`);
    return chunk;
}

/** The values of {@link FINISH_PARAMS}, for a material made while the stage records. */
export function finishUniforms(finish: FinishResolved): Record<string, number | number[]> {
    return { fxInk: [...finish.ink], fxPaper: [...finish.paper], fxStage: stageHeight(), fxSize: finish.size, fxStrength: finish.strength };
}

const PARAMS = `struct Params { color: vec4f, half: vec3f, form: f32, line: f32, ${FINISH_PARAMS} }\n`;

const SURFACE = `
/** Pixels to the nearest edge of the face this is on: a box's sides, a cylinder's rims, a cone's foot. */
fn face_edge(in: SurfaceIn) -> f32 {
    if (u.form < 0.5 || (u.form > 2.5 && u.form < 3.5)) { return 1e4; }
    let px = finish_px(in.world);
    let tilt = max(dot(normalize(in.normal), normalize(in.view)), 0.35);
    if (u.form < 1.5) {
        let d = (u.half - abs(in.local)) / px;
        return (d.x + d.y + d.z - min(d.x, min(d.y, d.z)) - max(d.x, max(d.y, d.z))) * tilt;
    }
    let side = (u.half.y + select(-abs(in.local.y), in.local.y, u.form > 3.5)) / px;
    let rim = (u.half.x - length(in.local.xz)) / px;
    return max(side, rim) * tilt;
}
fn shade(in: SurfaceIn) -> vec4f {
    let o = finished_at(to_linear(u.color.rgb) * in.color, in.normal, 0.0, face_edge(in), in);
    return vec4f(o.rgb, o.a * u.color.a);
}
`;

/** The mesh again, a line's width larger and seen from behind. A box's corners and a cylinder's rims go out squarely, so the line doesn't split there. */
const OUTLINE = `
fn vertex(in: VertexIn) -> Vertex {
    var v = new_vertex(in);
    var out = in.normal;
    if (u.form > 2.5) { out = normalize(in.position + in.normal * 1e-4); }
    else if (u.form > 1.5) { out = vec3f(normalize(in.position.xz + in.normal.xz * 1e-4 + vec2f(1e-7)) * step(1e-4, length(in.position.xz)), sign(in.position.y)).xzy; }
    else if (u.form > 0.5) { out = sign(in.position); }
    v.position = in.position + out * u.line * finish_px(to_world(in.position));
    return v;
}
fn shade(in: SurfaceIn) -> vec4f { return vec4f(to_linear(u.fxInk.rgb), u.fxInk.a * u.color.a); }
`;

const surfaces = new Map<string, { readonly face: string; readonly outline: string }>();

function programs(finish: FinishResolved): { readonly face: string; readonly outline: string } {
    let made = surfaces.get(finish.source);
    if (!made) {
        surfaces.set(finish.source, made = {
            face: `${finishWgsl(finish)}${PARAMS}${SURFACE}`,
            outline: `${PARAMS}${MEASURE}${OUTLINE}`,
        });
    }
    return made;
}

/** What a finish is told of a geometry's flat faces: 1 a box, 2 a cylinder, 3 any other form with hard edges round its middle, 4 a cone, 0 a smooth one. */
function formOf(geometry: Geometry3D | undefined): { form: number; half: [number, number, number] } {
    // One shape where it was made; a solid of several steps is told nothing.
    const plain = geometry instanceof Solid ? geometry.plain() : null;
    const o = (plain && plain.places.length === 0 ? plain.shape : { type: "" }) as { type: string } & Partial<Record<"width" | "height" | "depth" | "cornerRadius", number>> & { radius?: unknown };
    const h = (o.height ?? 1) / 2;
    const r = typeof o.radius === "number" ? o.radius : o.radius === undefined ? 1 : null;
    if (o.type === "box" && !o.cornerRadius) return { form: 1, half: [(o.width ?? 1) / 2, h, (o.depth ?? 1) / 2] };
    if (o.type === "cylinder" && r !== null) return { form: 2, half: [r, h, r] };
    if (o.type === "cone" && r !== null) return { form: 4, half: [r, h, r] };
    if (o.type === "polyhedron" || o.type === "cylinder") return { form: 3, half: [1, 1, 1] };
    return { form: 0, half: [1, 1, 1] };
}

export interface FinishMaterialOptions {
    readonly color: readonly number[];
    readonly finish: FinishResolved;
    readonly geometry?: Geometry3D;
    /** What else the material carries: `opacity`, `faces`, `blend`. */
    readonly material?: Readonly<Record<string, unknown>>;
    /** Drawn instead when the finish does not compile. */
    readonly fallback?: Material3D;
}

/** The passes a mesh in this finish is drawn in: its faces, then the outline round them when the finish has one. */
export function finishMaterial({ color, finish, geometry, material = {}, fallback }: FinishMaterialOptions): readonly Material3D[] {
    const { face, outline } = programs(finish);
    // A shader surface answers its own alpha: the material's `opacity` only turns blending on.
    const opacity = (color[3] ?? 1) * (typeof material.opacity === "number" ? material.opacity : 1);
    const paint = (source: string, line: number, more: object) => ({
        type: "surface", ...material, opacity, toneMapped: false, ...more,
        ...shaderSource3D("finish", source, { uniforms: { color: [color[0], color[1], color[2], opacity], ...formOf(geometry), line, ...finishUniforms(finish) } }),
    }) as unknown as Material3D;
    // Faces hide the outline behind them even while the mesh fades, when a blended surface would not write depth.
    const passes = [paint(face, 0, { fallback, depthWrite: true })];
    if (finish.outline > 0) passes.push(paint(outline, finish.outline, { faces: "back" }));
    return passes;
}

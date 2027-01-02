// Encodes core's Scene3D into the word stream ms-render3d decodes
// (crates/render3d/src/scene/read.rs; format in docs-3d-renderer.md).
//
// The encoder stays thin: it writes the descriptors' own values (NaN for an
// unset number, so the renderer applies its defaults), parses colours
// with core's parseColor (gamma-encoded sRGB; the renderer linearizes), and
// calls core's own helpers where core already owns the answer: camera
// placement, solids (a plain shape goes as its numbers, see solids.ts) and
// parametric surfaces (evaluated to buffers here).

import {
    bladeFoot3D, partMaterial3D, parseColor, solidOf, fitLight3D, fogLengths3D, NO_PASS, type BufferGeometry3D, type Geometry3D, type LightData3D, type Material3D,
    type MaterialParts3D, type RenderIssue, type Scene3D, type Scene3DOp, onFolds3D, surfacesOf3D, type ScatterOp3D, studioData3D, toneOf, type ToneData3D, type Transform3D,
} from "@motionscript/core";
import { drawsIn } from "./chosen";
import { EACH, shortOf, writeBuffer, NOTHING, writeGeometry, takesLight, GeometryTable, GPU, REF } from "./geometry-table";
import type { ModelFile } from "./gltf";
import { lowestAtRest } from "./ground";
import { materialIssue, uvsOf, writeMaterial, type MaterialContext } from "./materials";
import { modelGeometry, poseModel } from "./model";
import { type Motion3D, Moves } from "./moves";
import { Nearby, Scopes } from "./nearby";
import { type ProgramHost, type ProgramTable, type ShaderScope3D, ShaderWriter } from "./programs";
import { rowsPicture } from "./scatter";
import { hostMeshes, levelsOf, meshIn, posed, ScatterTable, stand, type Drawn, type KeptCopies, type Reading } from "./scattered";
import { lit, writeLight, writeCamera, looksAt, type SceneHost, isHere, writable, writeStudio } from "./settings";
import { namesHave, partNames, writeText } from "./solids";
import { colorTexels, gpuSampler, isPicture3D, writePicture, type TextureTable } from "./textures";
import { type VecIn, type EncodeReport, type DrawnMaterials, Writer, writeTransform, writePlaces } from "./writer";

export const MAGIC = 0x52334431;
export const VERSION = 45;
/** In place of a material: the one written at the word after. */
const AGAIN = 0xffff;

const NO_TONE = 0;
const TONE: Record<ToneData3D["type"], number> = { linear: 1, reinhard: 2, cineon: 3, aces: 4, agx: 5, neutral: 6, shader: 7 };
const POST_TYPES: ReadonlySet<string> = new Set(["shader", "bloom", "outline", "ssr"]);

const hasNoUvs = (g: Geometry3D) => g.type === "gpu" || (g.type === "buffer" && !g.uv);
const NO_PARTS: MaterialParts3D = {};

const LONGEST = 64;

/** All there is to a material that has only numbers, words and switches, as a key; null of any other. */
function plainKey(material: Material3D): string | null {
    if (typeof material !== "object" || material === null) return null;
    let key = "";
    for (const name in material) {
        const value: unknown = (material as Record<string, unknown>)[name];
        // A shader's source costs more to read than it saves.
        if (typeof value === "string") { if (value.length > LONGEST) return null; key += `${name}="${value}"`; }
        else if (typeof value === "number" || typeof value === "boolean") key += `${name}=${value} `;
        else if (value !== undefined) return null;
    }
    return key;
}

/** Pictures on a mesh with nothing that says where they lie. */
function missingUvs(g: Geometry3D, materials: readonly Material3D[], node: string, report: EncodeReport): void {
    if (!hasNoUvs(g)) return;
    const uvs = materials.map(uvsOf);
    const say = (at: string, message: string) => materialIssue(report, node, at, message);
    if (g.type === "buffer" && uvs.some((m) => m.read)) {
        say("maps.projection", "This mesh has no UVs, so its pictures have no place on it: add `projection: \"object\"` and a `size` in metres to `maps`, which needs none, or give the geometry `uv`.");
    }
    if (g.type === "gpu" && uvs.some((m) => m.measured)) {
        say("maps.size", "The UVs of a mesh that a GPU program makes can't be measured: they are taken to be metres. Have the program write them so, or use `projection: \"object\"`.");
    }
}

/** A name in `parts` that nothing on the mesh has. */
function unknownParts(g: Geometry3D, parts: object, node: string, report: EncodeReport): void {
    const names = partNames(g);
    if (!names) return;
    for (const name of Object.keys(parts)) {
        if (names.includes(name) || partNames(g, true)!.includes(name)) continue;
        report.issues?.push({ kind: "missing", feature: `mesh:part:${name}`, message: `\`parts\` names "${name}", but nothing on this mesh is called that. ${namesHave(name, names, "solid" in g)}`, ...(node && { nodeId: node }) });
    }
}

/** What a node's own drawing calls its parts, for what is drawn inside it and belongs to one. */
interface NodeScope {
    node: string;
    above: NodeScope | null;
    names: Set<string> | undefined;
    solid: boolean;
    /** Something of it is not there to ask yet. */
    unknown: boolean;
}

/** Geometry before solids were values, which a stored document may still hold. */
const SHAPES = new Set(["box", "sphere", "cylinder", "cone", "torus", "torusKnot", "capsule", "polyhedron", "plane", "circle", "ring", "lathe", "tube", "extrude"]);
const GEOMETRIES = new Set(["solid", "buffer", "parametric", "edges", "wireframe", "modelGeometry", "gpu"]);

function unknownGeometry(type: string, node: string): RenderIssue {
    const instead = SHAPES.has(type)
        ? `Write \`Solid.${type}(…)\` in code, or \`{ "type": "solid", "v": 1, "root": "a", "nodes": { "a": { "op": "${type}", … } } }\` in a document.`
        : "It can be a `Solid`, or one of those `Geo` makes.";
    return { kind: "data", feature: `3d:geometry:${type}`, lacks: "object", message: `Nothing is drawn for a geometry of type "${type}", as there is none. ${instead}`, ...(node && { nodeId: node }) };
}

const NO_NAMES: readonly string[] = [];

/**
 * Encodes a recorded scene. `report` collects what will not draw. With
 * `geometries`, geometry goes by reference to defs the renderer keeps (pass
 * the same table every frame of one renderer scene), and the words are good until the next
 * scene is encoded with it; without, inline.
 */
export function encodeScene3D(
    scene: Scene3D,
    report: EncodeReport = { unsupported: new Set() },
    textures?: TextureTable,
    geometries?: GeometryTable,
    programs?: { host: ProgramHost; table: ProgramTable },
    host?: SceneHost,
    motion?: Motion3D,
): Uint32Array {
    const w = geometries?.words ?? new Writer();
    w.n = 0;
    geometries?.begin();
    textures?.begin();
    programs?.table.begin();
    const shaders = new ShaderWriter(w, programs?.host, programs?.table, (t) => {
        const picture = isPicture3D(t);
        const bound = textures !== undefined && picture && isHere(t, host);
        if (!textures || !picture) report.unsupported.add("texture:map");
        w.u(bound ? 1 : 0);
        if (bound) writePicture(w, t, colorTexels(t), textures);
    }, gpuSampler, report);
    const glass: NonNullable<MaterialContext["glass"]> = { any: false }, lighting = scene.lightingDescriptor();
    const root: ShaderScope3D = { node: "", time: scene.elapsed ?? 0 };
    const at: ShaderScope3D[] = [root];
    const here = (): ShaderScope3D => at[at.length - 1];
    const ctx = (): MaterialContext => ({ shaders, at: here(), textures, lighting, root, report, glass, here: (t) => isHere(t, host) });
    // The node scopes the ops sit in (core puts the node id on a push's `key`).
    const scopes: string[] = [""];
    let within: NodeScope = { node: "", above: null, names: undefined, solid: false, unknown: false };
    const opened: NodeScope[] = [within];
    const abouts: { name: string; node: string; of: NodeScope | null }[] = [];
    const named = (g: Geometry3D, parts: object | undefined) => {
        if (parts && g !== NOTHING) unknownParts(g, parts, here().node, report);
        if (g === NOTHING) within.unknown = true;
        if ("solid" in g) within.solid = true;
        for (const name of partNames(g) ?? NO_NAMES) (within.names ??= new Set()).add(name);
    };
    const gpuArguments = (g: Geometry3D) => {
        if (g.type === "gpu") shaders.ref(g.indirect, here());
    };
    const loaded = (src: string): ModelFile | null => {
        const file = host?.model?.(src) ?? null;
        if (!file) report.unsupported.add("model-not-loaded");
        for (const what of file?.unread ?? []) report.unsupported.add(`model:${src}:${what}`);
        return file;
    };
    /** A geometry out of a model file, or one the modeler makes, as the buffers it is, wherever it sits. */
    const resolved = (g: Geometry3D): Geometry3D => {
        if (g.type === "edges" || g.type === "wireframe") {
            const source = resolved(g.source);
            return source === g.source ? g : { ...g, source };
        }
        if (g.type === "solid") {
            const solid = solidOf(g);
            if (solid.plain()) return g;
            if (!host?.solid) report.unsupported.add("solid");
            return host?.solid?.(solid, here().node) ?? NOTHING;
        }
        if (!GEOMETRIES.has(g.type)) {
            (report.issues ??= []).push(unknownGeometry(String((g as { type: unknown }).type), here().node));
            return NOTHING;
        }
        if (g.type === "buffer") {
            const short = shortOf(g);
            if (short.length === 0) return g;
            const n = Math.floor(g.position.length / 3), { node } = here();
            for (const k of short) {
                const feature = `3d:buffer:${k}`;
                if (report.issues?.some((said) => said.feature === feature && (said.nodeId ?? "") === node)) continue;
                (report.issues ??= []).push({ kind: "data", feature, message: `This mesh is drawn without its \`${k}\`: it has ${n} vertices and \`${k}\` ${g[k]!.length} numbers, not ${EACH[k]} for each.`, ...(node && { nodeId: node }) });
            }
            return { ...g, ...Object.fromEntries(short.map((k) => [k, undefined])) };
        }
        if (g.type !== "modelGeometry") return g;
        const file = loaded(g.src);
        return (file && modelGeometry(file, g.node)) ?? NOTHING;
    };
    /** Whether any of a mesh's materials lies on its edges or in its creases. */
    const liesOnFolds = (material: Material3D, parts: MaterialParts3D = {}): boolean => [material, ...Object.values(parts).map((part) => partMaterial3D(material, part))].some((m) => !m?.wireframe && onFolds3D(m));
    const geometry = (given: Geometry3D, kind: string, folds = false): Geometry3D => {
        const g = resolved(given);
        if (folds && g.type === "gpu") materialIssue(report, here().node, "layers", "The triangles of a mesh that a GPU program makes can't be looked at, so nothing lies on its `\"edges\"` and `\"creases\"`: use another `where` for the layer.");
        if (g.type === "gpu") {
            w.u(GPU);
            shaders.ref(g.vertices, here());
            shaders.ref(g.indices, here());
            w.u(g.count ?? 0);
            w.u(g.bounds ? 1 : 0);
            if (g.bounds) { w.vec(g.bounds.min); w.vec(g.bounds.max); }
        } else if (geometries) {
            w.u(REF);
            w.u(geometries.drawn(geometries.ref(g, scopes[scopes.length - 1], kind, report), here().node));
        } else writeGeometry(w, g, report, takesLight(kind));
        return g;
    };
    const ratio = host?.pixelRatio ?? 1;
    const writeLine = ({ mode, joined, shape }: Extract<Scene3DOp, { kind: "line" }>) => {
        const metres = shape.weightUnit === "m";
        w.u(mode === "segments" ? (joined ? 3 : 1) : mode === "loop" ? 2 : 0);
        w.u(metres ? 1 : 0);
        w.f(metres ? shape.weight : shape.weight * ratio);
        for (const cap of [shape.cap, shape.startCap, shape.endCap]) w.u(cap === "round" ? 1 : cap === "square" ? 2 : 0);
        w.u(shape.join === "round" ? 1 : shape.join === "bevel" ? 2 : 0);
        w.f(shape.miterLimit);
        w.f(shape.dashOffset);
        w.u(shape.dash.length);
        w.floats(shape.dash);
    };
    let opAt = 0;
    const drawnWith = (materials: DrawnMaterials["materials"]) => report.drawn?.set(opAt, { node: here().node, materials });
    /** Where this frame's materials are written: of many meshes few differ in what they are made of. By all there is to one, and by itself where it means the same: `at` is null of one that means the same anywhere. */
    const written = new Map<string | Material3D, { from: number; at: ShaderScope3D | null }>();
    /** What a mesh of `g` is made of, and each part of it that is something else. */
    const surface = (g: Geometry3D, material: Material3D, parts: MaterialParts3D = NO_PARTS) => {
        let known = written.get(material), key: string | null = null;
        if (known?.at && known.at !== here()) known = undefined;
        if (!known && (key = plainKey(material)) !== null && (known = written.get(key))) written.set(material, known);
        if (known) { w.u(AGAIN); w.u(known.from); }
        else {
            const from = w.n, said = report.issues?.length ?? 0;
            writeMaterial(w, material, ctx());
            // What is wrong with it is said of each that has it.
            if ((report.issues?.length ?? 0) === said) {
                const place = { from, at: key === null ? here() : null };
                written.set(material, place);
                if (key !== null) written.set(key, place);
            }
        }
        if (parts === NO_PARTS) {
            if (report.drawn) drawnWith([{ material }]);
            if (hasNoUvs(g)) missingUvs(g, [material], here().node, report);
            w.u(0);
            return;
        }
        const list = Object.entries(parts);
        drawnWith([{ material }, ...list.map(([part, own]) => ({ part, material: partMaterial3D(material, own) }))]);
        missingUvs(g, [material, ...list.map(([, part]) => partMaterial3D(material, part))], here().node, report);
        w.u(list.length);
        for (const [name, part] of list) {
            writeText(w, name);
            writeMaterial(w, partMaterial3D(material, part), ctx(), { name, mesh: material });
        }
    };
    const misfit = (of: { misfits?: Readonly<Record<string, unknown>>; strays?: Readonly<Record<string, string>> }) => {
        if (!of.misfits && !of.strays) return;
        const { misfits: parts = {}, strays = {} } = of;
        for (const [name, message] of Object.entries(strays)) materialIssue(report, here().node, name, `${message} It is left out.`);
        for (const [name, given] of Object.entries(parts)) {
            const instead = typeof given === "string" ? ` Write \`{ fill: ${JSON.stringify(given)} }\` for a colour.` : given === false ? " Leave it `undefined` where there is none." : "";
            materialIssue(report, here().node, `parts.${name}`, `\`parts.${name}\` is ${JSON.stringify(given)}, which is no material, and is left out.${instead}`);
        }
    };
    // One that core recorded is settled already; this is for one made by hand.
    const meshes = hostMeshes((solid) => host?.solid?.(solid, "") ?? null, (src) => host?.model?.(src) ?? null);
    scene._settle(meshes);
    if (scene.issues.length > 0) (report.issues ??= []).push(...scene.issues);
    w.u(MAGIC);
    w.u(VERSION);
    w.f(host?.pixelRatio ?? 1);

    const tone = scene.toneSettings(), curve = toneOf(tone?.mapping);
    w.u(curve === null ? NO_TONE : TONE[curve?.type ?? "neutral"]);
    if (curve?.type === "shader") shaders.shader("tone", curve, root);
    w.f(2 ** (tone?.exposure ?? 0));
    const shadows = scene.shadowSettings() || null;
    w.u(shadows ? 1 : 0);
    w.u(shadows?.quality === "low" ? 0 : shadows?.quality === "high" ? 2 : 1);
    const fog = scene.fogDescriptor();
    const air = fog?.type === "volume" ? fog : null, thick = fog?.type === "thick" ? fog : null, distance = fog?.type === "distance" ? fog : null;
    w.u(thick ? 2 : distance ? 1 : 0);
    w.color((distance ?? thick)?.color);
    const unsaid = fogLengths3D(looksAt(scene.cameraDescriptor()) ?? 5);
    w.f(distance?.near ?? unsaid.near);
    w.f(distance?.far ?? unsaid.far);
    w.f(thick ? thick.density ?? unsaid.density : undefined);
    const env = scene.environmentDescriptor();
    const surroundings = (env?.blend ? [[env.blend.from, 1 - env.blend.amount], [env, env.blend.amount]] as const : env ? [[env, 1]] as const : [])
        .flatMap(([e, weight]) => writable(e, weight, host, report));
    w.u(env?.background && !surroundings.some((s) => s.lost) ? 1 : 0);
    w.f(env?.blur);
    w.u(surroundings.length);
    for (const { of, weight, picture } of surroundings) {
        w.u(of.shader ? 2 : picture ? 1 : 0);
        w.f(of.intensity);
        w.f(weight);
        w.vec(of.rotation as VecIn);
        w.f(of.shadow);
        if (of.shader) shaders.shader("sky", of.shader, root);
        else if (picture) {
            w.u(picture.id);
            w.u(picture.sun ? 1 : 0);
            if (picture.sun) for (const v of [...picture.sun.direction, ...picture.sun.color]) w.f(v);
        } else writeStudio(w, studioData3D(of.studio));
    }
    // v14: something to stand on. Under all there is: what the renderer sees, unless that moves.
    const ground = scene.groundLevel(), indirect = scene.indirectSettings();
    w.u(ground === null ? 0 : 1);
    // Told below, once what is scattered at rest can be asked for.
    const level = w.n, rest = ground === "auto" && (shadows || indirect) ? scene.atRest() : null;
    if (ground !== null) {
        w.f(ground !== "auto" ? ground : undefined);
    }
    // A preview's: 0 for as many rays as the scene asks for, 1 for fewer of them, and `null` for none.
    const fewer = host?.rays === "light" ? null : host?.rays === "balanced" ? 1 : 0;
    if (fewer === null && (indirect?.rays || scene.postEffects().some((p) => p.type === "ssr" && p.rays))) {
        report.issues?.push({ kind: "missing", feature: "3d:rays", message: "This is a light preview: bounced light and reflections are found without rays, so an export is another picture" });
    }
    // v17: indirect light. v19: its reach, and how much of the renderer's own comes on top. 2: found by rays. 3 (v41): by fewer.
    w.u(!indirect ? 0 : indirect.rays && fewer !== null ? 2 + fewer : 1);
    if (indirect) {
        const { reach, ownReach = reach === undefined ? 1 : 0, strength, bounce } = indirect;
        for (const v of [reach ?? 0, ownReach, strength, bounce]) w.f(v);
    }
    // v5: volumetric fog, post.
    w.u(air ? 1 : 0);
    if (air) {
        shaders.shader("air", air, root);
        w.u(air.steps ?? 48);
        w.f(air.reach);
    }
    // A stored pass of a type this renderer has no code for would otherwise leave the count and the words disagreeing.
    const post = scene.postEffects().filter((p) => {
        if (POST_TYPES.has(p.type)) return true;
        const gone = NO_PASS[(p as { type: string }).type];
        if (gone) report.issues?.push({ kind: "data", feature: `3d:post:${(p as { type: string }).type}`, message: gone });
        else report.unsupported.add(`post:${p.type}`);
        return false;
    });
    w.u(post.length);
    for (const p of post) {
        if (p.type === "shader") { w.u(0); shaders.shader("post", p, root); }
        else if (p.type === "bloom") { w.u(1); w.f(p.threshold); w.f(p.strength); w.f(p.radius); }
        else if (p.type === "outline") {
            // v44: its kinds of line, a weight of 0 for one it doesn't draw.
            w.u(4);
            for (const line of [p.edge ?? (p.crease ? null : {}), p.crease]) {
                w.color(line?.color ?? p.color);
                w.f(line ? (line.weight ?? p.weight ?? 2) * (host?.pixelRatio ?? 1) : 0);
            }
        }
        else if (p.type === "ssr") { w.u(p.rays && fewer !== null ? 6 + fewer : 5); w.f(p.strength); w.f(p.reach); w.f(p.thickness); }
    }

    // v28: motion blur.
    const moves = motion && new Moves(motion);
    w.u(moves ? 1 : 0);
    if (moves) {
        w.floats(moves.blur);
        w.u(motion.ghosts === undefined ? 0 : motion.ghosts + 1);
    }

    const keys: string[] = [];
    const ops = scene.ops().filter((op) => {
        if (op.kind === "push") keys.push(op.transform?.key ?? keys.at(-1) ?? "");
        else if (op.kind === "pop") keys.pop();
        return op.kind !== "light" || lit(op.light, keys.at(-1) ?? "", report);
    });
    // Where the scopes stand, only for scenes that ask.
    const scattering = ops.some((op) => op.kind === "scatter");
    const stood = new Scopes();
    const drew = (of: Drawn["of"], t: Transform3D | undefined) => { if (scattering) stood.drew(of, t); };
    const reading: Reading = {
        mesh: (g) => {
            const made = g.type === "solid" ? host?.solid?.(solidOf(g), here().node) ?? null : resolved(g);
            if (!made && !host?.solid) report.unsupported.add("solid");
            return made === NOTHING ? null : meshIn(made);
        },
        model: loaded,
        picture: (mask) => (!("picture" in mask) ? null : typeof mask.picture === "string" ? host?.mask?.(mask.picture) ?? null : rowsPicture(mask.picture)),
    };
    const scatters = geometries?.scatters ?? new ScatterTable();
    /** The same, with what is in `of` for a mask to be near to. */
    const readingIn = (of: Scene3D, slots: string): Reading => {
        let nearby: Nearby | undefined;
        const read: Reading = {
            ...reading,
            near: (mask, op, world, say) => {
                nearby ??= new Nearby(of.ops(), {
                    mesh: reading.mesh, model: reading.model, elsewhen: (id) => of.lastWith(id) !== null,
                    stand: (other, at, around, slot) => stand(scatters, `${slots}${slot}`, other, at, around, read, () => { }),
                });
                return nearby.placed(op, () => nearby!.to(mask, op, world, say));
            },
        };
        return read;
    };
    if (ground === "auto" && rest) {
        // What there is to say of a geometry is said where it is drawn, with its node.
        const said = report.issues?.length ?? 0;
        const there = (g: Geometry3D) => { const found = resolved(g); return found === NOTHING ? null : found; };
        const atRest = readingIn(rest, "rest|");
        const lowest = lowestAtRest(rest, { geometry: there, model: (src) => host?.model?.(src) ?? null, scatter: (op, parent, around, n) => stand(scatters, `rest|${n}`, op, parent, around, atRest, () => { }) });
        if (report.issues) report.issues.length = said;
        w.setF(level, Math.min(lowest ?? 0, 0));
    }
    const now = readingIn(scene, "");
    /** Copies over a surface: how many draws it took. */
    const scatter = (op: ScatterOp3D): number => {
        const { node, time } = here(), slot = `${scopes[scopes.length - 1]}|${nthScatter++}`;
        const stands = stand(scatters, slot, op, stood.world, () => stood.around(), now, (what, message, kind = "data") => {
            const feature = `3d:scatter:${what}`;
            if (!report.issues?.some((said) => said.feature === feature && said.message === message && (said.nodeId ?? "") === node)) (report.issues ??= []).push({ kind, feature, message, ...(node && { nodeId: node }) });
        });
        if (!stands) return 0;
        const { plan, things, feet, sets, frame } = stands;
        let draws = 0, brought: KeptCopies | null = null;
        things.forEach(({ meshes }, i) => {
            const set = sets[i], foot = feet[i];
            if (!set || set.count === 0) return;
            const height = foot.max[1] - foot.min[1], long = Math.max(height, foot.max[0] - foot.min[0], foot.max[2] - foot.min[2]);
            const { wind } = plan, { fresh } = set;
            for (const { mesh, material, parts, given } of meshes) {
                const lods: { mesh: BufferGeometry3D; error: number }[] = [{ mesh, error: 0 }];
                const faces = (g: BufferGeometry3D) => (g.index?.length ?? g.position.length / 3) / 3;
                if (given && (given.type !== "solid" || faces(mesh) > 64)) for (const level of levelsOf(given)) {
                    // What there is to say of a thing was said of itself.
                    const said = report.issues?.length ?? 0;
                    const simpler = level.geometry.type === "buffer" ? level.geometry : host?.solid?.(level.geometry, node);
                    if (report.issues) report.issues.length = said;
                    if (simpler && faces(simpler) > 0 && faces(simpler) < faces(lods[lods.length - 1].mesh) * 0.6) lods.push({ mesh: simpler, error: level.error });
                }
                lods.forEach((lod, k) => {
                    w.u(13);
                    w.u(set.id);
                    w.f(lod.error * set.size);
                    w.f((lods[k + 1]?.error ?? 0) * set.size);
                    w.f(foot.min[1]);
                    w.f(height);
                    w.f(long * set.size);
                    w.f(foot.fine * set.size);
                    // For grass, 1 and how wide a blade is at its foot, of the tuft's height.
                    w.f(given && bladeFoot3D(given) > 0 && bladeFoot3D(lod.mesh) > 0 ? 1 + foot.fine * bladeFoot3D(lod.mesh) / height : foot.fine < height * 0.25 ? 1 : 0);
                    w.f(plan.grow);
                    for (const v of [wind.direction, wind.strength, wind.speed, wind.gust, time]) w.f(v);
                    const brings = fresh && brought !== set;
                    w.u(brings ? 1 : 0);
                    if (brings) {
                        brought = set;
                        w.floats(set.min);
                        w.floats(set.max);
                        w.u(set.count);
                        w.floats(set.data);
                        w.u(set.cells.length);
                        for (const c of set.cells) {
                            w.u(c.first);
                            w.u(c.count);
                            w.floats(c.min);
                            w.floats(c.max);
                        }
                    }
                    w.v3({ x: set.size, y: set.size, z: set.size });
                    const drawn = geometry(lod.mesh, `scatter${k}`);
                    surface(drawn, material, parts);
                    if (k === 0 && parts) unknownParts(drawn, parts, node, report);
                    writeTransform(w, { ...(frame && posed(frame)), visible: op.transform?.visible, shadow: op.transform?.shadow, renderOrder: op.transform?.renderOrder }, report);
                    draws++;
                    opAt++;
                });
            }
        });
        scatters.sent(slot);
        // Its strays are told with what else is wrong with the scatter.
        op.things.forEach(({ misfits }) => misfit({ misfits }));
        return draws;
    };
    let nthScatter = 0, nthCopies = 0;
    const counted = w.n;
    let count = ops.length;
    w.u(count);
    /** How many draws each scatter took. */
    const scattered: number[] = [];
    const lights: { light: LightData3D; node: string }[] = [];
    for (const op of ops) {
        switch (op.kind) {
            case "push": {
                const key = (op.transform as { key?: unknown } | undefined)?.key;
                scopes.push(key === undefined ? `${scopes[scopes.length - 1]}/${scopes.length}` : String(key));
                at.push({ node: key === undefined ? "" : String(key), time: (op.transform as { time?: number } | undefined)?.time ?? at[at.length - 1].time });
                if (key !== undefined) within = { node: String(key), above: within, names: undefined, solid: false, unknown: false };
                opened.push(within);
                if (scattering) stood.push(op.transform);
                w.u(1); writeTransform(w, op.transform, report, moves?.push(op.transform));
                break;
            }
            case "pop":
                moves?.pop();
                if (scopes.length > 1) { scopes.pop(); at.pop(); opened.pop(); stood.pop(); within = opened[opened.length - 1]; }
                w.u(2);
                break;
            case "light":
                w.u(3); writeLight(w, op.light, shaders, ctx().at, report);
                lights.push({ light: fitLight3D(op.light), node: ctx().at.node });
                break;
            case "camera": {
                w.u(4); w.f(op.shot ?? 0); writeCamera(w, op.camera, here().node, report);
                if (!moves) break;
                const was = moves.camera();
                w.u(was ? 1 : 0);
                // What is wrong with it was said of that frame.
                if (was) writeCamera(w, was, "", { unsupported: new Set() });
                break;
            }
            case "mesh": {
                w.u(5);
                const g = geometry(op.geometry, op.kind, liesOnFolds(op.material, op.parts));
                surface(g, op.material, op.parts);
                misfit(op);
                if (op.about === undefined) { named(g, op.parts); drew(op.geometry, op.transform); }
                else abouts.push({ name: op.about, node: here().node, of: within.above });
                gpuArguments(op.geometry);
                writeTransform(w, op.transform, report, moves?.op(op));
                break;
            }
            case "instances": {
                w.u(6);
                const g = geometry(op.geometry, op.kind, liesOnFolds(op.material, op.parts));
                surface(g, op.material, op.parts);
                misfit(op);
                named(g, op.parts);
                gpuArguments(op.geometry);
                writeTransform(w, op.transform, report, moves?.op(op));
                const list = () => {
                    writePlaces(w, op.instances, report);
                    const colors = op.colors ?? [];
                    w.u(colors.length);
                    for (const c of colors) {
                        const [r, g, b, a] = typeof c === "string" ? parseColor(c) : (c as readonly number[]);
                        w.f(r); w.f(g); w.f(b); w.f(a ?? 1);
                    }
                };
                // Id 0 is a list for this frame alone.
                if (geometries) geometries.copies.write(w, `${scopes[scopes.length - 1]}|${nthCopies++}`, op, report, list);
                else { w.u(0); w.u(1); list(); }
                break;
            }
            case "points":
                w.u(7); geometry(op.geometry, op.kind); writeMaterial(w, op.material, ctx());
                misfit(op);
                gpuArguments(op.geometry);
                writeTransform(w, op.transform, report, moves?.op(op));
                break;
            case "line":
                drawnWith([{ material: op.material }]);
                w.u(8); geometry(op.geometry, op.kind); writeMaterial(w, op.material, ctx());
                misfit(op);
                if (op.geometry.type === "gpu" && (op.shape.weightUnit === "m" || op.shape.weight !== 1)) materialIssue(report, here().node, "stroke.weight", "The lines a GPU program makes are one pixel wide, whatever their `stroke`.");
                writeLine(op);
                gpuArguments(op.geometry);
                writeTransform(w, op.transform, report, moves?.op(op));
                break;
            case "sprite":
                drawnWith([{ material: op.material }]);
                misfit(op);
                w.u(9); writeMaterial(w, op.material, ctx()); writeTransform(w, op.transform, report, moves?.op(op));
                break;
            case "particles":
                w.u(11);
                misfit(op);
                geometry(op.geometry, op.kind);
                writeMaterial(w, op.material, ctx());
                w.u(op.count);
                w.u(op.sort === "depth" ? 1 : 0);
                w.f(op.soft);
                shaders.ref(op.from, here());
                shaders.ref(op.indirect, here());
                writeTransform(w, op.transform, report, moves?.op(op));
                break;
            case "volume":
                w.u(12);
                misfit(op);
                w.f(op.width); w.f(op.height); w.f(op.depth);
                writeMaterial(w, op.material, ctx());
                writeTransform(w, op.transform, report, moves?.op(op));
                break;
            case "scatter": {
                moves?.op(op);
                const draws = scatter(op);
                scattered.push(draws);
                count += draws - 1;
                break;
            }
            case "model": {
                w.u(10); writeTransform(w, op.transform, report, moves?.op(op));
                drew(op, op.transform);
                misfit(op);
                const file = loaded(op.src);
                if (!file && /\.obj(?:$|[?#])/i.test(op.src)) report.issues?.push({ kind: "data", feature: "3d:model:obj", lacks: "object", message: `"${op.src}" is an OBJ file, and only glTF models load, as .glb or .gltf: convert it.`, ...(here().node && { nodeId: here().node }) });
                const parts = file ? poseModel(file, op.animation, op.parts) : [];
                drawnWith(parts.map((p) => ({ part: p.own, material: p.material })));
                w.u(parts.length);
                for (const p of parts) {
                    const { geometry: g, kind } = p.primitive;
                    w.u(kind === "points" ? 1 : kind === "segments" ? 2 : 0);
                    if (kind === "segments") w.f(ratio);
                    if (geometries) { w.u(REF); w.u(geometries.drawn(geometries.model(g, kind), here().node)); }
                    else writeBuffer(w, g, takesLight(kind));
                    if (kind === "mesh") missingUvs(g, [p.material], here().node, report);
                    writeMaterial(w, p.material, ctx());
                    w.floats(p.unit);
                    w.u(p.matrices.length / 16);
                    w.floats(p.matrices);
                    w.u((p.joints ? 1 : 0) | (p.weights ? 2 : 0) | (p.bounds ? 4 : 0));
                    if (p.joints) { w.u(p.joints.length / 12); w.floats(p.joints); }
                    if (p.weights) { w.u(p.weights.length); w.floats(p.weights); }
                    if (p.bounds) w.floats(p.bounds);
                }
                break;
            }
        }
        if (op.kind !== "scatter") opAt++;
    }
    w.set(counted, count);
    for (const { name, node, of } of abouts) {
        if (of?.unknown || of?.names?.has(name)) continue;
        const message = `\`part\` is "${name}", but nothing the node around it draws is called that. ${namesHave(name, [...(of?.names ?? [])], of?.solid ?? false)}`;
        report.issues?.push({ kind: "missing", feature: `part:${name}`, message, ...(node && { nodeId: node }) });
    }
    if (geometries) geometries.end(w);
    else w.u(0);
    const some = lights.flatMap(({ light: { only }, node }, nth) => (only ? [{ only, node, nth }] : []));
    w.u(some.length);
    for (const { only, node, nth } of some) {
        const { draws, missing } = drawsIn(ops, only, scattered);
        for (const name of missing) (report.issues ??= []).push({ kind: "missing", feature: `3d:light:only:${name}`, message: `A light is \`only\` for "${name}", but no node of the scene has that \`key\` or \`id\`.`, ...(node && { nodeId: node }) });
        w.u(nth);
        w.u(draws.length);
        w.words(draws);
    }
    const chosen = post.flatMap((p, nth) => (p.type === "outline" && p.only ? [{ only: p.only, nth }] : []));
    w.u(chosen.length);
    for (const { only, nth } of chosen) {
        const { draws, missing } = drawsIn(ops, only, scattered);
        for (const name of missing) (report.issues ??= []).push({ kind: "missing", feature: `3d:post:only:${name}`, message: `An outline is \`only\` of "${name}", but no node of the scene has that \`key\` or \`id\`.` });
        w.u(nth);
        w.u(draws.length);
        w.words(draws);
    }
    shaders.programs(programs ? scene.sims() : [], { meshes, surfacesOf: (node, program) => surfacesOf3D(scene, node, program) }, (pass, by) => {
        w.u(pass.only ? 1 : 0);
        if (pass.only) {
            const { draws, missing } = drawsIn(ops, pass.only, scattered);
            for (const name of missing) (report.issues ??= []).push({ kind: "missing", feature: `gpu:scene:${name}`, message: `\`Gpu.scene\` draws only "${name}" into \`${pass.into}\`, but no node of the scene has that \`key\` or \`id\`.`, ...(by.node && { nodeId: by.node }) });
            w.u(draws.length);
            w.words(draws);
        }
        w.u(pass.material ? 1 : 0);
        if (pass.material) writeMaterial(w, pass.material, { ...ctx(), at: by });
    });
    const asked = programs?.table.surfaces.end() ?? [];
    w.u(asked.length);
    for (const { id, words } of asked) {
        w.u(id);
        w.u(words.length);
        w.words(words);
    }
    const gone = textures?.end() ?? [];
    w.u(gone.length);
    w.words(gone);
    w.u(host?.single ? 1 : 0);
    const { under } = scene;
    if (under) {
        if (under.color !== undefined) {
            const [r, g, b, a = 1] = typeof under.color === "string" ? parseColor(under.color) : under.color;
            w.color([r, g, b, a * under.opacity]);
        }
        else if (glass.tinted !== undefined && !env?.background) {
            materialIssue(report, glass.tinted, "glass.tint", "Glass colours what the scene has behind it, and a canvas's `fill` where that is a plain colour. This `fill` is a picture or a pattern: where only that is behind, it shows darker and without the glass's colour. Put it into the scene, on a wide `plane3d` far back, or as the environment's background.");
        }
    }
    return w.view();
}

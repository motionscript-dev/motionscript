import { isLitMaterial3D, Mat, multiply4, partMaterial3D, resolveLitMaterial3D, type BufferGeometry3D, type LitMaterial3D, type Material3D, type MaterialParts3D, type Matrix4 } from "@motionscript/core";
import { comparedSize, maskAt, type StagePhoto3D } from "../stage3d/compare";
import { Stage3DError } from "../stage3d/error";
import { hiddenAt } from "../stage3d/mask-geometry";
import { cutPicture, drawRegion, seenIn, viewOf, type Region3D } from "../stage3d/photo-view";
import { composeSheet, resizePicture } from "../stage3d/sheet";
import type { Stage3D, StagePicture3D } from "../stage3d/stage";
import { describePart3D, round, stageSubject3D, subjectNotes3D } from "../stage3d/subject";
import type { StageBrightness3D, StageBrightnessOptions3D, StageWrap3D, StageWrapOptions3D } from "../stage3d/wrap";
import { middleOf } from "./light";
import { toLinear, toSrgb, type WrapPhoto } from "./look";
import { surfaceOf, type WrapPiece } from "./surface";
import { flatArea, wrapPhotos, type WrapPicture } from "./wrap";

/** A sheet's cells at a `scale` of 1. */
const CELL = { width: 734, height: 734 };

/** What the photos go on: a mesh of the scene, or a model file. */
interface Mesh {
    op: number;
    name: string;
    /** What each part that takes them is made of, `""` for what has no name. */
    take: Map<string, Material3D>;
    /** Where each of those is in the pieces: one for all, but in a file. */
    piece: Map<string, number>;
    left: string[];
    material: Material3D;
    parts: MaterialParts3D;
    model?: string;
    /** Of a file, by the names in `take`: the keys of the meshes on each of its pictures. */
    keys: Map<string, string[][]>;
}

/** The two pictures of what is looked up by place, and those of the parts of model files with places of their own. */
interface Pictures {
    tiled: StagePicture3D | null;
    flat: ReadonlyMap<number, readonly StagePicture3D[]>;
}

export async function wrapStage(stage: Stage3D, options: StageWrapOptions3D): Promise<StageWrap3D> {
    const { photos } = options, subject = stageSubject3D(stage, options), notes = subjectNotes3D(stage, subject);
    const { pieces, meshes } = piecesOf(stage, subject.parts, options, notes);
    const wrap = wrapPhotos({ pieces, photos: photos.map(photoOf), size: options.size, light: options.light });
    const colours: Pictures = { tiled: wrap.tiled?.color ?? null, flat: new Map([...wrap.flat].map(([piece, pictures]) => [piece, pictures.map(({ color }) => color)])) };

    let brightness = 1;
    const reliefOf = (piece: number) => (options.relief ?? 0) / scaleOf(pieces[piece]);
    const made = (mesh: Mesh, name: string, { tiled }: Pictures): Material3D => {
        const piece = mesh.piece.get(name)!, own = mesh.take.get(name)!;
        return Mat.wrapped({ color: tiled!, map: wrap.tiled!.map, piece, brightness, ...keptOf(own, reliefOf(piece)).look });
    };
    const materials = (pictures: Pictures) => new Map(meshes.map((mesh) => {
        const parts: Record<string, Material3D> = { ...mesh.parts };
        if (!mesh.model) for (const name of mesh.left) parts[name] = mesh.parts[name] ? partMaterial3D(mesh.material, mesh.parts[name]) : mesh.material;
        for (const [name, own] of mesh.take) {
            const flat = pictures.flat.get(mesh.piece.get(name)!);
            if (flat) mesh.keys.get(name)!.forEach((keys, on) => { for (const key of keys) parts[key] = coloured(own, flat[on]); });
            else if (name !== "") parts[name] = made(mesh, name, pictures);
        }
        return [mesh.op, { material: mesh.take.has("") ? made(mesh, "", pictures) : mesh.material, parts }];
    }));

    const views = photos.map((photo) => viewOf(photo.camera!, photo.reference));
    const by = await brightnessOf(stage, subject.omit, views, photos.map(photoOf), (factor) => { brightness = factor; return materials(colours); });
    // Two parts in a hundred nobody sees.
    const dim = by !== null && by > DIM;
    brightness = by === null || dim || Math.abs(Math.log(by)) < 0.03 ? 1 : round(by, 2);
    if (dim) notes.push("This stage is much dimmer at this time than the photos, so the colours were left as they are and look dark in it. For a scene of the evening that is right; else set the lights, or lay the photos on at a brighter moment.");
    if (brightness !== 1) for (const picture of [...colours.flat.values()].flat()) lighten(picture, brightness);

    // The first photo, and the one from the side most unlike it.
    const scale = options.scale ?? 1;
    const unlike = (i: number) => views[0].forward.reduce((sum, v, k) => sum + v * views[i].forward[k], 0);
    const shown = photos.length > 1 ? [0, photos.map((_, i) => i).slice(1).reduce((best, i) => (unlike(i) < unlike(best) ? i : best))] : [0];
    const cell = { width: Math.round(CELL.width * scale), height: Math.round(CELL.height * scale) }, wrapped = materials(colours), frames: { image: StagePicture3D; label: string }[] = [];
    for (const i of shown) {
        const { reference, name } = photos[i], region = around(stage, subject.omit, views[i], reference), fit = Math.min(cell.width / region.width, cell.height / region.height);
        const size = { width: Math.max(1, Math.round(region.width * fit)), height: Math.max(1, Math.round(region.height * fit)) }, label = (name ?? `photo ${i + 1}`).toUpperCase();
        frames.push({ image: resizePicture(cutPicture(reference, region), size.width, size.height), label: `PHOTO ${label}` });
        frames.push({ image: await drawRegion(stage, views[i], region, size, { look: "real", plain: true, omit: subject.omit, materials: wrapped }), label: `MODEL FROM ${label}` });
    }
    const { min, max } = subject.bounds, [x, y, z] = wrap.blind, reach = Math.hypot(max.x - min.x, max.y - min.y, max.z - min.z) / 2;
    const view = viewOf({ camera: {
        type: "perspective" as const, fov: 26, target: { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 },
        orbit: (Math.atan2(x, z) * 180) / Math.PI, elevation: (Math.asin(y) * 180) / Math.PI, distance: (reach / Math.tan((13 * Math.PI) / 180)) * 1.02,
    } }, { width: 2400, height: 1800 }), all = around(stage, subject.omit, view, { width: 2400, height: 1800 });
    const fit = Math.min(cell.width / all.width, cell.height / all.height), size = { width: Math.round(all.width * fit), height: Math.round(all.height * fit) };
    const side = (pictures: Pictures) => drawRegion(stage, view, all, size, { look: "real", plain: true, omit: subject.omit, materials: materials(pictures) });
    frames.push({ image: await side(colours), label: "THE SIDE PHOTOS SHOW LEAST" });
    frames.push({ image: await side({ tiled: wrap.tiled && tinted(wrap.tiled), flat: new Map([...wrap.flat].map(([piece, picture]) => [piece, picture.map(tinted)])) }), label: `THERE PINK IS MADE UP: ${percent(wrap.unseen)} OF ALL` });

    const largest = [...(wrap.tiled ? [wrap.tiled.color] : []), ...[...colours.flat.values()].flat()].reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a));
    const laid = meshes.map((mesh) => ({ mesh, names: [...mesh.take.keys()].filter((name) => !wrap.flat.has(mesh.piece.get(name)!)) })).filter(({ names }) => names.length > 0);
    const report = {
        stage: stage.id, frame: stage.frame, size: { width: largest.width, height: largest.height }, unseen: round(wrap.unseen), slanted: round(wrap.slanted),
        texel: round(wrap.texel, 6), finest: round(wrap.finest, 6), light: wrap.light && { taken: round(wrap.light.taken, 2), uneven: round(wrap.light.uneven), explained: round(wrap.light.explained), error: round(wrap.light.error), each: wrap.light.each }, brightness, dim, disputed: { ...wrap.disputed, share: round(wrap.disputed.share) }, shaded: { ...wrap.shaded, share: round(wrap.shaded.share) },
        gains: wrap.gains.map(({ photo, gain }) => ({ photo, gain: gain.map((v) => round(v)) as [number, number, number] })),
        parts: wrap.parts.map((part) => ({ ...part, area: round(part.area, 6), unseen: round(part.unseen) })),
        meshes: laid.map(({ mesh, names }) => ({
            node: mesh.name, left: mesh.left, ...(mesh.model && { model: mesh.model }),
            parts: names.map((name) => { const piece = mesh.piece.get(name)!, { said, computed } = keptOf(mesh.take.get(name)!, reliefOf(piece)); return { name, piece, material: said, computed }; }),
        })),
        notes,
    };
    const lost = new Map<string, string[]>();
    for (const { mesh, names } of laid) for (const name of names) for (const what of keptOf(mesh.take.get(name)!, 0).lost) lost.set(what, [...(lost.get(what) ?? []), name || mesh.name]);
    for (const [what, names] of lost) notes.push(`${[...new Set(names)].join(", ")} had \`${what}\`, which cannot go under photos and is gone. Skip what needs it.`);
    const open = photos.flatMap(({ name, mask }, i) => (mask ? [] : [name ?? `photo ${i + 1}`]));
    if (open.length > 0) notes.push(`${open.join(", ")}: no mask, so where the model reaches past the subject it takes what is behind it.`);
    if (wrap.plain.length > 0) notes.push(`No photo shows a large enough patch of ${wrap.plain.join(", ")} to take its grain from: what is filled in there is plain.`);
    const models = meshes.flatMap((mesh) => {
        const pictures = new Map([...mesh.take.keys()].flatMap((name) => { const flat = colours.flat.get(mesh.piece.get(name)!); return flat ? mesh.keys.get(name)!.flatMap((keys, on) => keys.map((key) => [key, flat[on]] as const)) : []; }));
        return mesh.model && pictures.size > 0 ? [{ src: mesh.model, node: mesh.name, pictures }] : [];
    });
    return { tiled: wrap.tiled && { color: wrap.tiled.color, map: wrap.tiled.map }, models, sheet: composeSheet(frames, 2).sheet, report, text: [...linesOf(report), ...notes] };
}

/** A stage that wants the colours lighter by more than this is dark on purpose or not lit yet, and white paint would come out of making up for it. */
const DIM = 2;

/** What `brightness` makes the model as bright, in this stage's light, as the photos show it. `null` where too little of it shows. */
async function brightnessOf(stage: Stage3D, omit: readonly number[], views: ReturnType<typeof viewOf>[], photos: readonly WrapPhoto[], materials: (brightness: number) => ReadonlyMap<number, { material: Material3D; parts?: Record<string, Material3D> }>): Promise<number | null> {
    const wanted: number[] = [], STEP = 1.25;
    // What differs between the two is only a number, so the pictures go to the GPU once.
    const looks = [materials(1), materials(STEP)];
    for (const [i, { picture, mask, hidden }] of photos.entries()) {
        const { region, size, photo, counts } = smallOf(stage, omit, views[i], { picture, mask, hidden });
        const drawn = (look: number) => drawRegion(stage, views[i], region, size, { look: "real", plain: true, omit, materials: looks[look] });
        const one = await drawn(0), two = await drawn(1);
        for (let p = 0; p < size.width * size.height; p++) {
            if (!counts(p)) continue;
            const [is, brighter, shown] = [one, two, photo].map(({ data }) => Math.log(Math.max(0.002, luminance(data, p * 4))));
            // Only what the photos were laid on answers to it, and what the screen can still show brighter.
            const answer = (brighter - is) / Math.log(STEP);
            if (answer > 0.35) wanted.push((shown - is) / answer);
        }
    }
    return wanted.length < 400 ? null : Math.min(4, Math.max(0.25, Math.exp(middleOf(wanted))));
}

const GREY = "#a0a0a0", GREY_BYTES = [160, 160, 160];

/** Seen on a plain grey model, as its own paint, which nobody knows to be right, would pass for light. */
export async function stageDimness(stage: Stage3D, options: StageBrightnessOptions3D): Promise<StageBrightness3D | null> {
    const subject = stageSubject3D(stage, options), seen: number[] = [];
    const plain = new Map(subject.parts.map((part) => [part.op, { material: Mat.lit({ fill: GREY, roughness: 1 }), parts: {} }]));
    for (const { picture, view, mask, hidden } of options.photos.map(photoOf)) {
        const { region, size, counts } = smallOf(stage, subject.omit, view, { picture, mask, hidden });
        const { data } = await drawRegion(stage, view, region, size, { look: "real", plain: true, omit: subject.omit, materials: plain });
        for (let i = 0; i < size.width * size.height; i++) {
            if (counts(i)) seen.push(luminance(data, i * 4));
        }
    }
    if (seen.length < 400) return null;
    // What is well lit, as `light.ts` takes it of a photo: the middle of the second fifth from the brightest.
    const lit = seen.sort((a, b) => a - b)[Math.floor(seen.length * 0.7)];
    return { brightness: round(luminance(GREY_BYTES, 0) / Math.max(0.002, lit)), bounds: subject.bounds };
}

/** What a photo shows of the model, small, and which of its pixels show the model. */
function smallOf(stage: Stage3D, omit: readonly number[], view: ReturnType<typeof viewOf>, { picture, mask, hidden }: Pick<WrapPhoto, "picture" | "mask" | "hidden">) {
    const region = around(stage, omit, view, picture), fit = Math.min(1, 320 / Math.max(region.width, region.height)), size = { width: Math.max(1, Math.round(region.width * fit)), height: Math.max(1, Math.round(region.height * fit)) };
    const counts = (i: number) => {
        const x = i % size.width, y = Math.floor(i / size.width);
        const at = Math.min(picture.height - 1, region.y + Math.floor((y + 0.5) / fit)) * picture.width + Math.min(picture.width - 1, region.x + Math.floor((x + 0.5) / fit));
        return !((mask && !mask.data[at]) || hidden?.data[at]);
    };
    return { region, size, counts, photo: resizePicture(cutPicture(picture, region), size.width, size.height) };
}

const luminance = (data: ArrayLike<number>, o: number) => 0.2126 * toLinear(data[o]) + 0.7152 * toLinear(data[o + 1]) + 0.0722 * toLinear(data[o + 2]);

function lighten({ data }: StagePicture3D, by: number): void {
    const to = Uint8Array.from({ length: 256 }, (_, v) => Math.round(255 * toSrgb(Math.min(1, toLinear(v) * by))));
    for (let i = 0; i < data.length; i++) if (i % 4 !== 3) data[i] = to[data[i]];
}

/** `material` with a photo for its colour, and its relief and roughness as they were. */
function coloured(material: Material3D, color: StagePicture3D): Material3D {
    const own = (isLitMaterial3D(material) ? material : {}) as LitMaterial3D;
    return { ...own, ...PHOTOGRAPHED, type: "lit", maps: { ...own.maps, color: { ...color, flipY: false } }, ...(own.maps?.metalness ? {} : { metalness: 0 }) };
}
const PHOTOGRAPHED = { fill: "#ffffff", vertexColors: false } as const;

type Parts = ReturnType<typeof stageSubject3D>["parts"];

function piecesOf(stage: Stage3D, parts: Parts, { only = [], skip = [] }: StageWrapOptions3D, notes: string[]): { pieces: WrapPiece[]; meshes: Mesh[] } {
    const pieces: WrapPiece[] = [], meshes: Mesh[] = [], plain: string[] = [], known = new Set<string>(), several: string[] = [], shiny: string[] = [], moved: string[] = [], files = new Set<string>();
    for (const part of parts) {
        const made = stage.geometry(part.op), name = describePart3D(part).node;
        part.nodes.forEach((id) => known.add(id));
        if (!made) continue;
        const takes = (key: string, material: Material3D) => {
            const says = (list: readonly string[]) => (key !== "" && list.includes(key)) || part.nodes.some((id) => list.includes(id));
            if (only.length > 0 ? !says(only) : says(skip)) return false;
            if (only.length === 0 && mirrors(material)) { shiny.push(key || name); return false; }
            return true;
        };
        const mesh: Mesh = { op: part.op, name, take: new Map(), piece: new Map(), left: [], material: made.material, parts: made.parts, model: made.model, keys: new Map() };
        const single = made.worlds.length === 1 && !(made.model && files.has(made.model));
        if (made.model) {
            const info = stage.model(made.model), runs = info?.meshes?.() ?? [];
            files.add(made.model);
            if (runs.length === 0) moved.push(name); else moved.push(...(info?.moved ?? []));
            for (const [key, own] of Object.entries(info?.materials ?? {})) {
                const all = runs.filter((run) => run.name === key);
                if (all.length === 0) continue;
                known.add(key);
                const material = made.parts[key] ? partMaterial3D(own, made.parts[key]) : own, wanted = single && takes(key, material);
                if (single && !wanted) mesh.left.push(key);
                for (const world of made.worlds) {
                    const sheets = wanted ? sheetsOf(all.map((run) => run.mesh)) : null, together = all.every((run) => run.world.every((v, i) => v === all[0].world[i]));
                    // Without places of their own, meshes of a name are told apart by where they are in the node, which must be one.
                    if (wanted && (sheets || together)) {
                        const { uv, ...mine } = joined(all.map((run) => (together ? run.mesh : placed(run.mesh, run.world))));
                        mesh.take.set(key, material);
                        mesh.piece.set(key, pieces.length);
                        if (sheets) mesh.keys.set(key, sheets.length === 1 ? [all.map((run) => run.key)] : all.map((run) => [run.key]));
                        pieces.push({ ...mine, ...(sheets && { uv, sheets }), name: key.startsWith("review:") ? name : key, world: together ? multiply4(world, all[0].world) : world });
                        continue;
                    }
                    if (wanted) several.push(key);
                    for (const run of all) pieces.push({ position: run.mesh.position, normal: run.mesh.normal, index: run.mesh.index, name: key, world: multiply4(world, run.world), take: null });
                }
            }
        } else if (made.mesh?.position?.length) {
            const { position, normal, index, parts: runs = [] } = made.mesh, named = [...new Set(runs.map((run) => run.name))].filter(Boolean);
            const covered = runs.reduce((sum, run) => sum + (run.name ? run.count : 0), 0), all = covered >= (index?.length ?? position.length / 3) ? named : ["", ...named];
            named.forEach((key) => known.add(key));
            if (single) for (const key of all) {
                const own = made.parts[key] ? partMaterial3D(made.material, made.parts[key]) : made.material;
                if (!takes(key, own)) { if (key !== "") mesh.left.push(key); continue; }
                const without = withoutTheWholes(own, made.parts[key]);
                if (without !== own) plain.push(key);
                mesh.take.set(key, without);
                mesh.piece.set(key, pieces.length);
            }
            for (const world of made.worlds) pieces.push({ name, position, normal, index, parts: runs, world, take: mesh.take.size > 0 ? new Set(mesh.take.keys()) : null });
        }
        if (!single) several.push(name);
        if (mesh.take.size > 0) meshes.push(mesh);
    }
    for (const name of [...only, ...skip]) {
        if (!known.has(name)) throw new Stage3DError(`Nothing of the model is called "${name}".`, "UNKNOWN_NODE", `Its nodes and named parts: ${[...known].join(", ")}.`);
    }
    if (meshes.length === 0) throw new Stage3DError("Nothing of the model is left to lay the photos on.", "NOTHING_TO_SHOW", "Skip less. Solids, raw geometry and model files can take photos, but not what bones move, points or lines.");
    if (shiny.length > 0) notes.push(`Left as they are: ${[...new Set(shiny)].join(", ")}, which let light through or are so smooth that they mirror, so a photo of them shows what is around them. \`only\` lays the photos on them all the same.`);
    if (moved.length > 0) notes.push(`Left as they are: ${[...new Set(moved)].join(", ")}: what bones move, or what is copied in the file, has no one place to lay a photo on.`);
    if (plain.length > 0) notes.push(`${[...new Set(plain)].join(", ")} had the maps and relief of the whole model only because ${plain.length > 1 ? "they say" : "it says"} none of ${plain.length > 1 ? "their" : "its"} own, and ${plain.length > 1 ? "go" : "goes"} without. Add \`maps\` and \`relief\` where you want them.`);
    if (several.length > 0) notes.push(`Left as they are: ${[...new Set(several)].join(", ")}, drawn in several places under one name, which cannot each look different. Meshes of a model file can, with UVs in which every spot has its own place, or with names of their own.`);
    return { pieces, meshes };
}

/** `own`, a part's material laid over the whole's, without the maps and relief it has from there: wrinkles of a skin are not those of its nails. */
function withoutTheWholes(own: Material3D, said: Material3D | undefined): Material3D {
    if (!said || !isLitMaterial3D(own) || said.type !== undefined) return own;
    const { maps: saidMaps, relief: saidRelief } = said as LitMaterial3D, { maps, relief: _, ...rest } = own;
    return maps === undefined || saidMaps !== undefined || saidRelief !== undefined ? own : rest;
}

/** So many pictures of its own a name of a file may take. */
const MOST_SHEETS = 16;

/** The first triangle on each picture that meshes of one name need for every spot to have its own place: one for all, or one for each. `null` where that is not to be had. */
function sheetsOf(meshes: readonly BufferGeometry3D[]): number[] | null {
    if (!meshes.every((mesh) => mesh.uv?.length)) return null;
    const { uv, index } = joined(meshes);
    if (flatArea(uv!, index!) !== null) return [0];
    if (meshes.length < 2 || meshes.length > MOST_SHEETS || !meshes.every((mesh) => flatArea(mesh.uv!, indexOf(mesh)) !== null)) return null;
    let start = 0;
    return meshes.map((mesh) => { const at = start; start += Math.floor(indexOf(mesh).length / 3); return at; });
}

/** `mesh` where `world` puts it. */
function placed(mesh: BufferGeometry3D, world: Matrix4): BufferGeometry3D {
    const { at, normal, index } = surfaceOf([{ name: "", position: mesh.position, normal: mesh.normal, index: indexOf(mesh), world }], Infinity);
    // What mirrors a mesh turns its triangles inside out.
    const [a, b, c, , d, e, f, , g, h, i] = world, mirrored = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e) < 0;
    if (mirrored) for (let t = 0; t + 2 < index.length; t += 3) [index[t + 1], index[t + 2]] = [index[t + 2], index[t + 1]];
    return { ...mesh, position: at, normal, index };
}

const indexOf = (mesh: BufferGeometry3D) => mesh.index ?? Uint32Array.from({ length: Math.floor(mesh.position.length / 3) }, (_, i) => i);

/** Several meshes in one space as one; its uvs only where all have them. */
function joined(meshes: readonly BufferGeometry3D[]): Pick<WrapPiece, "position" | "normal" | "index" | "uv"> {
    if (meshes.length === 1) return { position: meshes[0].position, normal: meshes[0].normal, index: indexOf(meshes[0]), uv: meshes[0].uv };
    const starts = meshes.map((_, i) => meshes.slice(0, i).reduce((sum, mesh) => sum + mesh.position.length / 3, 0));
    const all = (of: (mesh: BufferGeometry3D) => ArrayLike<number> | undefined) => (meshes.every((mesh) => of(mesh)?.length) ? Float32Array.from(meshes.flatMap((mesh) => Array.from(of(mesh)!))) : undefined);
    return { position: all((mesh) => mesh.position)!, normal: all((mesh) => mesh.normal), uv: all((mesh) => mesh.uv), index: Uint32Array.from(meshes.flatMap((mesh, i) => Array.from(indexOf(mesh), (v) => v + starts[i]))) };
}

/** So smooth that it mirrors what is around it, painted or not. */
const GLOSS = 0.15;

/** Whose colour in a photo is what is around it, and not its own. */
function mirrors(material: Material3D): boolean {
    if (!isLitMaterial3D(material)) return material.type !== "surface" && material.type !== undefined;
    const { metalness, roughness, opacity, glass, coat, maps } = resolveLitMaterial3D(material);
    return glass.amount > 0.2 || (opacity ?? 1) < 0.7 || (metalness > 0.6 && roughness < 0.4 && !maps.metalness) || (roughness < GLOSS && !maps.roughness) || (coat.amount > 0.5 && coat.roughness < GLOSS);
}

const KEPT = ["roughness", "metalness", "emission", "emissionStrength", "opacity", "transparent", "alphaTest", "faces", "wireframe", "blend", "toneMapped", "depthWrite", "depthTest", "polygonOffset", "polygonOffsetFactor", "polygonOffsetUnits"] as const;
const LOST = ["coat", "sheen", "subsurface", "glass", "brushed", "film", "mirror", "layers", "flat"] as const;
const PICTURED = ["normal", "orm", "occlusion", "roughness", "metalness", "emission"] as const;

/** What a part keeps of its own under the photos' colour: as `Mat.wrapped` takes it, as it can be written down (without the pictures that are `computed`), and what is `lost`, which `Mat.wrapped` cannot do. */
function keptOf(material: Material3D, photo: number): { look: Omit<Parameters<typeof Mat.wrapped>[0], "color" | "map">; said: Record<string, unknown>; computed: string[]; lost: string[] } {
    const own = (isLitMaterial3D(material) ? material : { roughness: 0.85 }) as LitMaterial3D & Record<string, unknown>, look: Record<string, unknown> = {}, computed: string[] = [];
    for (const key of KEPT) if (own[key] !== undefined) look[key] = own[key];
    look.roughness ??= isLitMaterial3D(material) ? 1 : 0.85;
    const { color: _color, opacity, height, ...maps } = own.maps ?? {}, pictured = PICTURED.some((key) => maps[key] !== undefined), relief: Record<string, number> = {};
    if (pictured) {
        look.maps = maps;
        for (const key of ["normal", "occlusion"] as const) if (own.relief?.[key] !== undefined) relief[key] = own.relief[key]!;
    }
    if (photo > 0) relief.photo = Number(photo.toPrecision(3));
    if (Object.keys(relief).length > 0) look.relief = relief;
    const said = { ...look };
    if (pictured) for (const key of PICTURED) if (typeof maps[key] === "object" && ("data" in maps[key] || "source" in maps[key])) computed.push(key);
    if (computed.length > 0) delete said.maps;
    const lost: string[] = LOST.filter((key) => (Array.isArray(own[key]) ? own[key].length > 0 : Boolean(own[key])));
    if (own.shading !== undefined && own.shading !== "lit") lost.push(`shading: "${own.shading}"`);
    if (opacity) lost.push("maps.opacity");
    if (height) lost.push("maps.height");
    return { look, said, computed, lost };
}

const scaleOf = ({ world: m }: WrapPiece) => Math.hypot(m[0], m[1], m[2]) || 1;

function photoOf({ name, reference, mask, hidden, camera }: StagePhoto3D, i: number): WrapPhoto {
    const what = name ?? `photo ${i + 1}`;
    if (!camera) throw new Stage3DError(`There is no camera for "${what}".`, "INVALID_CAMERA", "Solve the cameras first.");
    const size = comparedSize(reference, 1600), up = (small: ReturnType<typeof maskAt> | null) => small && { width: reference.width, height: reference.height, data: enlarged(small, reference) };
    return { name: what, picture: reference, view: viewOf(camera, reference), mask: mask ? up(maskAt(mask, reference, size)) : null, hidden: up(hiddenAt(hidden, reference, size)) };
}

function enlarged(from: { width: number; height: number; data: Uint8Array }, { width, height }: { width: number; height: number }): Uint8Array {
    if (from.width === width && from.height === height) return from.data;
    const out = new Uint8Array(width * height), across = Uint32Array.from({ length: width }, (_, x) => Math.min(from.width - 1, Math.floor(((x + 0.5) * from.width) / width)));
    for (let y = 0; y < height; y++) {
        const row = Math.min(from.height - 1, Math.floor(((y + 0.5) * from.height) / height)) * from.width;
        for (let x = 0; x < width; x++) out[y * width + x] = from.data[row + across[x]];
    }
    return out;
}

/** What of a photo the model takes up, with a margin. */
function around(stage: Stage3D, omit: readonly number[], view: ReturnType<typeof viewOf>, photo: { width: number; height: number }): Region3D {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const part of stage.parts) {
        if (!part.bounds || omit.includes(part.op)) continue;
        const { min, max } = part.bounds;
        for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) {
            const at = seenIn(view, { x, y, z });
            if (at) { x0 = Math.min(x0, at.x); x1 = Math.max(x1, at.x); y0 = Math.min(y0, at.y); y1 = Math.max(y1, at.y); }
        }
    }
    const x = Math.max(0, Math.floor(x0)), y = Math.max(0, Math.floor(y0)), width = Math.min(photo.width, Math.ceil(x1)) - x, height = Math.min(photo.height, Math.ceil(y1)) - y;
    return width > 8 && height > 8 ? { x, y, width, height } : { x: 0, y: 0, ...photo };
}

function tinted({ color: { width, height, data }, seen }: WrapPicture): StagePicture3D {
    const out = new Uint8Array(data);
    for (let i = 0; i < seen.length; i++) {
        const made = (1 - seen[i] / 255) * 0.75;
        out[i * 4] += (255 - out[i * 4]) * made;
        out[i * 4 + 1] *= 1 - made;
        out[i * 4 + 2] += (190 - out[i * 4 + 2]) * made;
    }
    return { width, height, data: out };
}

const percent = (share: number) => `${(share * 100).toFixed(0)}%`;

function linesOf({ size, unseen, slanted, parts, gains, light, disputed, shaded, brightness, texel, finest }: Omit<StageWrap3D["report"], "notes">): string[] {
    const off = gains.filter(({ gain }) => gain.some((v) => Math.abs(Math.log(v)) > 0.05)), blind = parts.filter((part) => part.unseen > 0.5).map(({ piece, part, unseen: share }) => `${part || piece} ${percent(share)}`);
    return [
        `${percent(unseen)} of the surface no photo shows: made up from what is around it. ${percent(slanted)} more is seen at a slant: its colour is the photos', its grain made up${blind.length > 0 ? `; most of it in ${blind.join(", ")}` : ""}.`,
        `The picture is ${size.width}x${size.height}, a pixel of it ${texel > finest * 1.3 ? `${round(texel / finest, 1)} of the closest photo's` : "as fine as the photos"}.`,
        ...(off.length > 0 ? [`Evened out: ${off.map(({ photo, gain }) => `"${photo}" x ${gain.map((v) => round(v, 2)).join(", ")}`).join("; ")} (red, green, blue).`] : []),
        ...(light ? [light.taken === 0
            ? `The light was left in: the form explains only ${percent(light.explained)} of how unevenly bright the photos are, so what is light and what is colour cannot be told apart.`
            : `Light taken out${light.taken < 1 ? ` by ${percent(light.taken)}` : ""}: ${light.each ? "each photo's own, as the thing seems to have been turned before the camera" : "one for all photos"}. The form explains ${percent(light.explained)} of how unevenly bright they are; shine stays in.`] : []),
        ...(brightness !== 1 ? [`Made ${brightness} x as bright, so that the model is as bright in this stage's light as in the photos: how bright a thing is by itself no photo says. For a scene lit otherwise change \`brightness\`.`] : []),
        ...(disputed.share > 0.05 ? [`On ${percent(disputed.share)} of what several photos show they show different things, most of it on ${disputed.on.join(", ")}: something stands before the model that no \`hidden\` names, or the form is off there.`] : []),
        ...(shaded.share > 0.05 ? [`On ${percent(shaded.share)} one photo is only darker than another, most of it on ${shaded.on.join(", ")}: shade, and nothing to name as \`hidden\`.`] : []),
    ];
}

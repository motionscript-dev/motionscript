import { isLitMaterial3D, Mat, multiply4, partMaterial3D, resolveLitMaterial3D, type BufferGeometry3D, type LitMaterial3D, type Material3D, type MaterialParts3D } from "@motionscript/core";
import { comparedSize, maskAt, type StagePhoto3D } from "../stage3d/compare";
import { Stage3DError } from "../stage3d/error";
import { hiddenAt } from "../stage3d/mask-geometry";
import { cutPicture, drawRegion, seenIn, viewOf, type Region3D } from "../stage3d/photo-view";
import { composeSheet, resizePicture } from "../stage3d/sheet";
import type { Stage3D, StagePicture3D } from "../stage3d/stage";
import { describePart3D, round, stageSubject3D, subjectNotes3D } from "../stage3d/subject";
import type { StageWrap3D, StageWrapOptions3D } from "../stage3d/wrap";
import type { WrapPhoto } from "./look";
import type { WrapPiece } from "./surface";
import { wrapPhotos, type WrapPicture } from "./wrap";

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
}

/** The two pictures of what is looked up by place, and those of the parts of model files with places of their own. */
interface Pictures {
    tiled: StagePicture3D | null;
    flat: ReadonlyMap<number, StagePicture3D>;
}

export async function wrapStage(stage: Stage3D, options: StageWrapOptions3D): Promise<StageWrap3D> {
    const { photos } = options, subject = stageSubject3D(stage, options), notes = subjectNotes3D(stage, subject);
    const { pieces, meshes } = piecesOf(stage, subject.parts, options, notes);
    const wrap = wrapPhotos({ pieces, photos: photos.map(photoOf), size: options.size, light: options.light });
    const colours: Pictures = { tiled: wrap.tiled?.color ?? null, flat: new Map([...wrap.flat].map(([piece, { color }]) => [piece, color])) };

    const reliefOf = (piece: number) => (options.relief ?? 0) / scaleOf(pieces[piece]);
    const made = (mesh: Mesh, name: string, { tiled, flat }: Pictures): Material3D => {
        const piece = mesh.piece.get(name)!, own = mesh.take.get(name)!, color = flat.get(piece);
        return color ? coloured(own, color) : Mat.wrapped({ color: tiled!, map: wrap.tiled!.map, piece, relief: reliefOf(piece), roughness: roughnessOf(own) });
    };
    const materials = (pictures: Pictures) => new Map(meshes.map((mesh) => {
        const parts: Record<string, Material3D> = { ...mesh.parts };
        if (!mesh.model) for (const name of mesh.left) parts[name] = mesh.parts[name] ? partMaterial3D(mesh.material, mesh.parts[name]) : mesh.material;
        for (const name of mesh.take.keys()) if (name !== "") parts[name] = made(mesh, name, pictures);
        return [mesh.op, { material: mesh.take.has("") ? made(mesh, "", pictures) : mesh.material, parts }];
    }));

    // The first photo, and the one from the side most unlike it.
    const views = photos.map((photo) => viewOf(photo.camera!, photo.reference)), scale = options.scale ?? 1;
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
    frames.push({ image: await side({ tiled: wrap.tiled && tinted(wrap.tiled), flat: new Map([...wrap.flat].map(([piece, picture]) => [piece, tinted(picture)])) }), label: `THERE PINK IS MADE UP: ${percent(wrap.unseen)} OF ALL` });

    const largest = [...(wrap.tiled ? [wrap.tiled.color] : []), ...colours.flat.values()].reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a));
    const laid = meshes.map((mesh) => ({ mesh, names: [...mesh.take.keys()].filter((name) => !wrap.flat.has(mesh.piece.get(name)!)) })).filter(({ names }) => names.length > 0);
    const report = {
        stage: stage.id, frame: stage.frame, size: { width: largest.width, height: largest.height }, unseen: round(wrap.unseen), slanted: round(wrap.slanted),
        texel: round(wrap.texel, 6), finest: round(wrap.finest, 6), light: wrap.light && { taken: round(wrap.light.taken, 2), uneven: round(wrap.light.uneven), explained: round(wrap.light.explained), error: round(wrap.light.error), each: wrap.light.each }, disputed: round(wrap.disputed),
        gains: wrap.gains.map(({ photo, gain }) => ({ photo, gain: gain.map((v) => round(v)) as [number, number, number] })),
        parts: wrap.parts.map((part) => ({ ...part, area: round(part.area, 6), unseen: round(part.unseen) })),
        meshes: laid.map(({ mesh, names }) => ({
            node: mesh.name, left: mesh.left, ...(mesh.model && { model: mesh.model }),
            parts: names.map((name) => ({ name, piece: mesh.piece.get(name)!, roughness: roughnessOf(mesh.take.get(name)!), relief: reliefOf(mesh.piece.get(name)!) })),
        })),
        notes,
    };
    const open = photos.flatMap(({ name, mask }, i) => (mask ? [] : [name ?? `photo ${i + 1}`]));
    if (open.length > 0) notes.push(`${open.join(", ")}: no mask, so where the model reaches past the subject it takes what is behind it.`);
    if (wrap.plain.length > 0) notes.push(`No photo shows a large enough patch of ${wrap.plain.join(", ")} to take its grain from: what is filled in there is plain.`);
    const models = meshes.flatMap((mesh) => {
        const pictures = new Map([...mesh.take.keys()].flatMap((name) => { const color = colours.flat.get(mesh.piece.get(name)!); return color ? [[name, color] as const] : []; }));
        return mesh.model && pictures.size > 0 ? [{ src: mesh.model, node: mesh.name, pictures }] : [];
    });
    return { tiled: wrap.tiled && { color: wrap.tiled.color, map: wrap.tiled.map }, models, sheet: composeSheet(frames, 2).sheet, report, text: [...linesOf(report), ...notes] };
}

/** `material` with a photo for its colour, and its relief and roughness as they were. */
function coloured(material: Material3D, color: StagePicture3D): Material3D {
    const own = (isLitMaterial3D(material) ? material : {}) as LitMaterial3D;
    return { ...own, ...PHOTOGRAPHED, type: "lit", maps: { ...own.maps, color: { ...color, flipY: false } }, ...(own.maps?.metalness ? {} : { metalness: 0 }) };
}
const PHOTOGRAPHED = { fill: "#ffffff", vertexColors: false } as const;

type Parts = ReturnType<typeof stageSubject3D>["parts"];

function piecesOf(stage: Stage3D, parts: Parts, { only = [], skip = [] }: StageWrapOptions3D, notes: string[]): { pieces: WrapPiece[]; meshes: Mesh[] } {
    const pieces: WrapPiece[] = [], meshes: Mesh[] = [], known = new Set<string>(), several: string[] = [], shiny: string[] = [], moved: string[] = [], files = new Set<string>();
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
        const mesh: Mesh = { op: part.op, name, take: new Map(), piece: new Map(), left: [], material: made.material, parts: made.parts, model: made.model };
        const single = made.worlds.length === 1 && !(made.model && files.has(made.model));
        if (made.model) {
            const info = stage.model(made.model), runs = info?.meshes?.() ?? [];
            files.add(made.model);
            if (runs.length === 0) moved.push(name);
            for (const [key, own] of Object.entries(info?.materials ?? {})) {
                const all = runs.filter((run) => run.name === key);
                if (all.length === 0) continue;
                known.add(key);
                const material = made.parts[key] ? partMaterial3D(own, made.parts[key]) : own, wanted = single && takes(key, material);
                if (single && !wanted) mesh.left.push(key);
                for (const world of made.worlds) {
                    // One picture for all of a name, which is all a file's meshes can be told apart by.
                    if (wanted && all.every((run) => run.world.every((v, i) => v === all[0].world[i]))) {
                        mesh.take.set(key, material);
                        mesh.piece.set(key, pieces.length);
                        pieces.push({ ...joined(all.map((run) => run.mesh)), name: key.startsWith("review:") ? name : key, world: multiply4(world, all[0].world) });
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
                if (takes(key, own)) { mesh.take.set(key, own); mesh.piece.set(key, pieces.length); } else if (key !== "") mesh.left.push(key);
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
    if (shiny.length > 0) notes.push(`Left as they are: ${[...new Set(shiny)].join(", ")}, which mirror or let light through, so a photo of them shows other things. Name them to lay the photos on them all the same.`);
    if (moved.length > 0) notes.push(`Left as they are: ${[...new Set(moved)].join(", ")}: what bones move, or what is copied in the file, has no one place to lay a photo on.`);
    if (several.length > 0) notes.push(`Left as they are: ${[...new Set(several)].join(", ")}, one mesh drawn in several places, which cannot each look different.`);
    return { pieces, meshes };
}

/** Several meshes in one space as one; its uvs only where all have them. */
function joined(meshes: readonly BufferGeometry3D[]): Pick<WrapPiece, "position" | "normal" | "index" | "uv"> {
    const indexed = (mesh: BufferGeometry3D) => mesh.index ?? Uint32Array.from({ length: mesh.position.length / 3 }, (_, i) => i);
    if (meshes.length === 1) return { position: meshes[0].position, normal: meshes[0].normal, index: meshes[0].index, uv: meshes[0].uv };
    const starts = meshes.map((_, i) => meshes.slice(0, i).reduce((sum, mesh) => sum + mesh.position.length / 3, 0));
    const all = (of: (mesh: BufferGeometry3D) => ArrayLike<number> | undefined) => (meshes.every((mesh) => of(mesh)?.length) ? Float32Array.from(meshes.flatMap((mesh) => Array.from(of(mesh)!))) : undefined);
    return { position: all((mesh) => mesh.position)!, normal: all((mesh) => mesh.normal), uv: all((mesh) => mesh.uv), index: Uint32Array.from(meshes.flatMap((mesh, i) => Array.from(indexed(mesh), (v) => v + starts[i]))) };
}

/** Whose colour in a photo is what is around it, and not its own. */
function mirrors(material: Material3D): boolean {
    if (!isLitMaterial3D(material)) return material.type !== "surface" && material.type !== undefined;
    const { metalness, roughness, transmission, opacity } = resolveLitMaterial3D(material) as { metalness?: number; roughness?: number; transmission?: number; opacity?: number };
    return (transmission ?? 0) > 0.2 || (opacity ?? 1) < 0.7 || ((metalness ?? 0) > 0.6 && (roughness ?? 1) < 0.4);
}

function roughnessOf(material: Material3D): number {
    return isLitMaterial3D(material) ? round((resolveLitMaterial3D(material) as { roughness?: number }).roughness ?? 0.85, 2) : 0.85;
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

function linesOf({ size, unseen, slanted, parts, gains, light, disputed, texel, finest }: Omit<StageWrap3D["report"], "notes">): string[] {
    const off = gains.filter(({ gain }) => gain.some((v) => Math.abs(Math.log(v)) > 0.05)), blind = parts.filter((part) => part.unseen > 0.5).map(({ piece, part, unseen: share }) => `${part || piece} ${percent(share)}`);
    return [
        `${percent(unseen)} of the surface no photo shows: made up from what is around it. ${percent(slanted)} more is seen at a slant: its colour is the photos', its grain made up${blind.length > 0 ? `; most of it in ${blind.join(", ")}` : ""}.`,
        `The picture is ${size.width}x${size.height}, a pixel of it ${texel > finest * 1.3 ? `${round(texel / finest, 1)} of the closest photo's` : "as fine as the photos"}.`,
        ...(off.length > 0 ? [`Evened out: ${off.map(({ photo, gain }) => `"${photo}" x ${gain.map((v) => round(v, 2)).join(", ")}`).join("; ")} (red, green, blue).`] : []),
        ...(light ? [light.taken === 0
            ? `The light was left in: the form explains only ${percent(light.explained)} of how unevenly bright the photos are, so what is light and what is colour cannot be told apart.`
            : `Light taken out${light.taken < 1 ? ` by ${percent(light.taken)}` : ""}: ${light.each ? "each photo's own, as the thing seems to have been turned before the camera" : "one for all photos"}. The form explains ${percent(light.explained)} of how unevenly bright they are; shine stays in.`] : []),
        ...(disputed > 0.08 ? [`On ${percent(disputed)} of what several photos show they differ: something stands before the model that no \`hidden\` names, or the form is off there.`] : []),
    ];
}

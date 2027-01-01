// glTF 2.0 (`.glb`, `.gltf`): a file's meshes, materials, skins and clips as the descriptors scenes are made of.
// Posing it is `model.ts`.

import type { BufferGeometry3D, LitMaterial3D, MaterialMaps3D, Texture3D } from "@motionscript/core";
import type { KeptClusters } from "./clusters";

/** A primitive's vertices, and what deforms them. Never mutated, so it is sent once. */
export interface ModelGeometry extends BufferGeometry3D {
    /** Four joints a vertex, and their weights. */
    skin?: { joints: Uint16Array; weights: Float32Array };
    morphs?: { position?: Float32Array; normal?: Float32Array }[];
    /** Where its {@link ModelTexture.second} pictures lie, two a vertex. */
    second?: Float32Array;
    /** Its file has the clusters of its large meshes (`CLUSTERS`), so it is drawn by them. */
    prepared?: boolean;
}

/** `second`: it lies by the mesh's second uvs, whatever place the material's other pictures have. */
export type ModelTexture = Exclude<Texture3D, string> & { second?: boolean };

export interface ModelPrimitive {
    geometry: ModelGeometry;
    kind: "mesh" | "points" | "segments";
    material: number;
    /** Each joint's vertices where the mesh was bound: min and max, empty boxes for joints that move none. */
    jointBounds?: Float32Array;
}

export interface ModelMesh {
    name?: string;
    primitives: ModelPrimitive[];
    weights?: number[];
}

export interface ModelNode {
    name?: string;
    parent: number;
    /** Translation, rotation, scale; a `matrix` in the file is taken apart. */
    position: number[];
    rotation: number[];
    scale: number[];
    mesh?: number;
    skin?: number;
    weights?: number[];
    /** EXT_mesh_gpu_instancing: 16 floats a copy. */
    instances?: Float32Array;
}

export interface ModelChannel {
    node: number;
    path: "translation" | "rotation" | "scale" | "weights";
    times: Float32Array;
    values: Float32Array;
    interpolation: "LINEAR" | "STEP" | "CUBICSPLINE";
}

export interface ModelClip {
    name?: string;
    duration: number;
    channels: ModelChannel[];
}

export interface ModelFile {
    nodes: ModelNode[];
    /** The nodes the file's scene shows, parents before children. */
    order: number[];
    meshes: ModelMesh[];
    skins: { joints: number[]; inverse: Float32Array }[];
    clips: ModelClip[];
    materials: { name?: string; material: LitMaterial3D; places: Place[] }[];
    /** What its large meshes are drawn by, where `prepareModel3D` saved it. */
    clusters?: KeptClusters[];
    /** What the file asks for that isn't read. */
    unread: string[];
}

/** What decodes a file's compressed parts. */
export interface ModelDecoders {
    meshopt?(count: number, stride: number, data: Uint8Array, mode: string, filter: string): Promise<Uint8Array>;
    draco?(data: Uint8Array, attributes: Readonly<Record<string, number>>): Promise<{ index: Uint32Array; attributes: Record<string, Float32Array>; joints: Record<string, Uint16Array> }>;
}

export interface ModelSource {
    /** Bytes of a file beside the model's. */
    file(uri: string): Promise<Uint8Array>;
    /** Takes an image's bytes, and gives the `src` materials name it by. */
    image(index: number, bytes: Uint8Array, mimeType: string | undefined): Promise<string>;
    decoders?: ModelDecoders;
}

export type Json = Record<string, any>;

/**
 * Of the whole file: `version`, and `meshes`, each a mesh's `key` and the `bufferView` its clusters are in. They fit no mesh but the one
 * they are of.
 */
export const CLUSTERS = "MOTIONSCRIPT_mesh_clusters";
/** The end of `FORM` in crates/clusters/src/pack.rs. The clusters of a file with another are made anew. */
export const CLUSTERS_VERSION = 5;

type Numbers = Int8Array<ArrayBuffer> | Uint8Array<ArrayBuffer> | Int16Array<ArrayBuffer> | Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer> | Float32Array<ArrayBuffer>;
interface NumbersOf { readonly BYTES_PER_ELEMENT: number; new (length: number): Numbers; new (of: ArrayBuffer, from?: number, length?: number): Numbers }
/** The arrays of each of glTF's kinds of number. */
const NUMBERS: Record<number, NumbersOf> = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const READ = new Set([
    "KHR_materials_unlit", "KHR_materials_emissive_strength", "KHR_materials_clearcoat", "KHR_materials_transmission", "KHR_materials_ior",
    "KHR_materials_volume", "KHR_materials_sheen", "KHR_materials_anisotropy", "KHR_materials_iridescence", "KHR_texture_transform", "KHR_mesh_quantization", "EXT_mesh_gpu_instancing", "EXT_meshopt_compression",
    "KHR_meshopt_compression", "KHR_draco_mesh_compression", "EXT_texture_webp", "EXT_texture_avif", "KHR_texture_basisu", CLUSTERS,
]);

/** A `data:` address's bytes. */
export function bytesOf(uri: string): { bytes: Uint8Array; type: string | undefined } {
    const comma = uri.indexOf(","), head = uri.slice(5, comma), body = uri.slice(comma + 1);
    const type = head.split(";")[0] || undefined;
    if (!head.endsWith(";base64")) return { bytes: new TextEncoder().encode(decodeURIComponent(body)), type };
    const text = atob(body), bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return { bytes, type };
}

export function container(bytes: Uint8Array): { json: Json; bin?: Uint8Array } {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const utf8 = new TextDecoder();
    if (bytes.length < 12 || view.getUint32(0, true) !== 0x46546c67) return { json: JSON.parse(utf8.decode(bytes)) };
    if (view.getUint32(4, true) !== 2) throw new Error(`glTF: version ${view.getUint32(4, true)}, only 2 is read`);
    let json: Json | undefined, bin: Uint8Array | undefined;
    for (let at = 12; at + 8 <= bytes.length; ) {
        const length = view.getUint32(at, true), type = view.getUint32(at + 4, true);
        const chunk = bytes.subarray(at + 8, at + 8 + length);
        if (type === 0x4e4f534a) json = JSON.parse(utf8.decode(chunk));
        else if (type === 0x004e4942) bin ??= chunk;
        at += 8 + length;
    }
    if (!json) throw new Error("glTF: no JSON in the file");
    return { json, bin };
}

/** A `.glb` or `.gltf`, with the files it names. */
export async function readGltf(file: Uint8Array, source: ModelSource): Promise<ModelFile> {
    const { json, bin } = container(file);
    if (json.asset?.version && !String(json.asset.version).startsWith("2.")) throw new Error(`glTF: version ${json.asset.version}, only 2 is read`);
    const required: string[] = json.extensionsRequired ?? [];
    const unread = ((json.extensionsUsed ?? []) as string[]).filter((e) => !READ.has(e));
    const impossible = required.filter((e) => !READ.has(e));
    if (impossible.length) throw new Error(`glTF: the file needs ${impossible.join(", ")}, which is not read`);

    const buffers = await Promise.all(((json.buffers ?? []) as Json[]).map(async (b, i): Promise<Uint8Array> => {
        if (b.uri === undefined) return i === 0 && bin ? bin : new Uint8Array(b.byteLength ?? 0);
        return b.uri.startsWith("data:") ? bytesOf(b.uri).bytes : source.file(b.uri);
    }));
    const views = await Promise.all(((json.bufferViews ?? []) as Json[]).map(async (v): Promise<Uint8Array> => {
        const packed = v.extensions?.EXT_meshopt_compression ?? v.extensions?.KHR_meshopt_compression;
        if (packed) {
            if (!source.decoders?.meshopt) throw new Error("glTF: a meshopt-compressed file needs a decoder");
            const data = buffers[packed.buffer].subarray(packed.byteOffset ?? 0, (packed.byteOffset ?? 0) + packed.byteLength);
            return source.decoders.meshopt(packed.count, packed.byteStride, data, packed.mode, packed.filter ?? "NONE");
        }
        return buffers[v.buffer].subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);
    }));

    /** An accessor's elements as they are stored, tightly packed, and what makes a normalized one a fraction. */
    const raw = (index: number): { data: ArrayLike<number>; width: number; count: number; scale: number } => {
        const a = json.accessors[index] as Json;
        const width = COMPONENTS[a.type], count: number = a.count;
        /** `n` elements of `w` numbers, one after another, of a view that has them `stride` bytes apart. */
        const packedOf = (view: number, offset: number, n: number, w: number, stride: number | undefined, type: number): Numbers => {
            const of = NUMBERS[type], size = of.BYTES_PER_ELEMENT, bytes = views[view], from = bytes.byteOffset + offset, row = size * w;
            if (n > 0 && offset + (n - 1) * (stride ?? row) + row > bytes.byteLength) throw new Error(`glTF: accessor ${index} reaches past the end of its data`);
            // Files and processors with WebGPU are both little-endian.
            if (stride === undefined || stride === row) return new of(bytes.buffer.slice(from, from + n * row) as ArrayBuffer);
            const out = new of(n * w);
            if (from % size === 0 && stride % size === 0) {
                const data = new of(bytes.buffer as ArrayBuffer, from, n > 0 ? ((n - 1) * stride + row) / size : 0), step = stride / size;
                for (let i = 0, to = 0; i < n; i++) for (let c = 0; c < w; c++) out[to++] = data[i * step + c];
                return out;
            }
            const to = new Uint8Array(out.buffer);
            for (let i = 0; i < n; i++) to.set(bytes.subarray(offset + i * stride, offset + i * stride + row), i * row);
            return out;
        };
        const view = json.bufferViews?.[a.bufferView] as Json | undefined, packed = view?.extensions?.EXT_meshopt_compression ?? view?.extensions?.KHR_meshopt_compression;
        const out = view ? packedOf(a.bufferView, a.byteOffset ?? 0, count, width, packed ? packed.byteStride : view.byteStride, a.componentType) : new NUMBERS[a.componentType](width * count);
        const size = out.BYTES_PER_ELEMENT;
        if (a.sparse) {
            const { indices, values, count: n } = a.sparse;
            const at = packedOf(indices.bufferView, indices.byteOffset ?? 0, n, 1, undefined, indices.componentType);
            const given = packedOf(values.bufferView, values.byteOffset ?? 0, n, width, undefined, a.componentType);
            for (let i = 0; i < n; i++) out.set(given.subarray(i * width, (i + 1) * width), at[i] * width);
        }
        const scale = a.normalized ? { 1: a.componentType === 5120 ? 127 : 255, 2: a.componentType === 5122 ? 32767 : 65535 }[size] ?? 1 : 1;
        return { data: out, width, count, scale };
    };
    const floats = (index: number): Float32Array => {
        const { data, scale } = raw(index);
        if (data instanceof Float32Array) return data;
        const out = new Float32Array(data.length);
        for (let i = 0; i < out.length; i++) out[i] = scale === 1 ? data[i] : Math.max(data[i] / scale, -1);
        return out;
    };

    // Images are decoded once each, however many textures show them.
    const images = new Map<number, Promise<string>>();
    const imageSrc = (index: number): Promise<string> => {
        let src = images.get(index);
        if (!src) {
            images.set(index, (src = (async () => {
                const image = json.images[index] as Json;
                if (image.bufferView !== undefined) return source.image(index, views[image.bufferView], image.mimeType);
                if (!image.uri) throw new Error(`glTF: image ${index} has no data`);
                if (!image.uri.startsWith("data:")) return source.image(index, await source.file(image.uri), image.mimeType);
                const { bytes, type } = bytesOf(image.uri);
                return source.image(index, bytes, image.mimeType ?? type);
            })()));
        }
        return src;
    };
    const texture = async (info: Json | undefined, colorSpace: "srgb" | "linear"): Promise<Texture3D | undefined> => {
        if (!info) return undefined;
        const t = json.textures[info.index] as Json;
        const image = t.extensions?.EXT_texture_avif?.source ?? t.extensions?.EXT_texture_webp?.source ?? t.source ?? t.extensions?.KHR_texture_basisu?.source;
        if (image === undefined) return undefined;
        const sampler = (json.samplers?.[t.sampler] ?? {}) as Json;
        const wrap = (w: number | undefined) => (w === 33071 ? "clamp" : w === 33648 ? "mirror" : "repeat") as "clamp" | "mirror" | "repeat";
        return {
            src: await imageSrc(image),
            flipY: false,
            colorSpace,
            wrapS: wrap(sampler.wrapS),
            wrapT: wrap(sampler.wrapT),
            ...(sampler.magFilter === 9728 ? { magFilter: "nearest" as const } : {}),
            ...(sampler.minFilter === 9728 || sampler.minFilter === 9984 ? { minFilter: "nearest" as const } : {}),
        } as Texture3D;
    };

    const materials = await Promise.all(((json.materials ?? []) as Json[]).map(async (m) => ({ name: m.name as string | undefined, ...await readMaterial(m, texture, unread) })));
    const plain = materials.length;
    materials.push({ name: undefined, material: { roughness: 1, metalness: 1 }, places: [] });

    // A primitive without normals draws its material in facets.
    const variants = new Map<number, number>();
    const variant = (index: number | undefined, flat: boolean): number => {
        const base = index ?? plain;
        if (!flat) return base;
        let at = variants.get(base);
        if (at === undefined) {
            at = materials.length;
            variants.set(base, at);
            materials.push({ ...materials[base], material: { ...materials[base].material, flat: true } });
        }
        return at;
    };

    const skins = ((json.skins ?? []) as Json[]).map((s) => ({
        joints: s.joints as number[],
        inverse: s.inverseBindMatrices !== undefined ? floats(s.inverseBindMatrices) : identities(s.joints.length),
    }));

    const meshes: ModelMesh[] = await Promise.all(((json.meshes ?? []) as Json[]).map(async (mesh): Promise<ModelMesh> => ({
        name: mesh.name,
        weights: mesh.weights,
        primitives: await Promise.all((mesh.primitives as Json[]).filter((p) => p.attributes?.POSITION !== undefined).map(async (p): Promise<ModelPrimitive> => {
            const at = p.attributes as Record<string, number>;
            const draco = p.extensions?.KHR_draco_mesh_compression as Json | undefined;
            if (draco && !source.decoders?.draco) throw new Error("glTF: a Draco-compressed file needs a decoder");
            const unpacked = draco ? await source.decoders!.draco!(views[draco.bufferView], draco.attributes) : undefined;
            const attribute = (name: string): Float32Array | undefined => unpacked?.attributes[name] ?? (at[name] === undefined ? undefined : floats(at[name]));
            const position = attribute("POSITION")!;
            const [place, other] = materials[p.material ?? plain].places;
            const normal = attribute("NORMAL"), color = attribute("COLOR_0");
            const uv = attribute(`TEXCOORD_${place?.set ?? 0}`) ?? attribute("TEXCOORD_0"), second = other && (attribute(`TEXCOORD_${other.set}`) ?? uv);
            const colorWidth = color ? color.length / (position.length / 3) : 3;
            let index = unpacked?.index ?? (p.indices === undefined ? undefined : Uint32Array.from(raw(p.indices).data));
            const mode: number = p.mode ?? 4;
            const seq = () => index ?? Uint32Array.from({ length: position.length / 3 }, (_, i) => i);
            if (mode === 5 || mode === 6) index = triangles(seq(), mode === 6);
            else if (mode === 2 || mode === 3) index = segments(seq(), mode === 2);
            const geometry: ModelGeometry = { type: "buffer", position };
            if (normal) geometry.normal = normal;
            if (uv) geometry.uv = uv;
            if (second) geometry.second = placed(second, other!);
            if (color) geometry.color = colorWidth === 4 ? color.filter((_, i) => i % 4 !== 3) : color;
            if (index) geometry.index = index;
            let jointBounds: Float32Array | undefined;
            if (at.JOINTS_0 !== undefined && at.WEIGHTS_0 !== undefined) {
                const joints = unpacked?.joints.JOINTS_0 ?? Uint16Array.from(raw(at.JOINTS_0).data);
                const weights = Float32Array.from(attribute("WEIGHTS_0")!);
                for (let i = 0; i < weights.length; i += 4) {
                    const sum = weights[i] + weights[i + 1] + weights[i + 2] + weights[i + 3];
                    if (sum > 0) for (let k = 0; k < 4; k++) weights[i + k] /= sum;
                    else weights[i] = 1;
                }
                geometry.skin = { joints, weights };
                jointBounds = boundsOfJoints(position, joints, weights);
                if (at.JOINTS_1 !== undefined && !unread.includes("more than four joints a vertex")) unread.push("more than four joints a vertex");
            }
            if (p.targets?.length) {
                geometry.morphs = (p.targets as Record<string, number>[]).map((t) => ({
                    position: t.POSITION === undefined ? undefined : floats(t.POSITION),
                    normal: t.NORMAL === undefined ? undefined : floats(t.NORMAL),
                }));
            }
            const kind = mode === 0 ? "points" : mode < 4 ? "segments" : "mesh";
            return { geometry, kind, material: variant(p.material, !normal && kind === "mesh"), jointBounds };
        })),
    })));

    const nodes = ((json.nodes ?? []) as Json[]).map((n): ModelNode => {
        const trs = n.matrix ? decompose(n.matrix) : { position: n.translation ?? [0, 0, 0], rotation: n.rotation ?? [0, 0, 0, 1], scale: n.scale ?? [1, 1, 1] };
        const copies = n.extensions?.EXT_mesh_gpu_instancing?.attributes as Record<string, number> | undefined;
        return { name: n.name, parent: -1, ...trs, mesh: n.mesh, skin: n.skin, weights: n.weights, instances: copies && instancesOf(copies, floats) };
    });
    ((json.nodes ?? []) as Json[]).forEach((n, i) => { for (const c of n.children ?? []) nodes[c].parent = i; });
    const order: number[] = [];
    const visit = (i: number) => {
        order.push(i);
        for (const c of (json.nodes[i].children ?? []) as number[]) visit(c);
    };
    const scene = json.scenes?.[json.scene ?? 0];
    for (const i of (scene?.nodes ?? nodes.map((_, i) => i).filter((i) => nodes[i].parent < 0)) as number[]) visit(i);

    const clips = ((json.animations ?? []) as Json[]).map((a): ModelClip => {
        const channels = (a.channels as Json[]).filter((c) => c.target?.node !== undefined && ["translation", "rotation", "scale", "weights"].includes(c.target.path)).map((c): ModelChannel => {
            const s = a.samplers[c.sampler] as Json;
            return { node: c.target.node, path: c.target.path, times: floats(s.input), values: floats(s.output), interpolation: s.interpolation ?? "LINEAR" };
        });
        return { name: a.name, duration: Math.max(0, ...channels.map((c) => c.times[c.times.length - 1] ?? 0)), channels };
    });
    // Copied, or they held on to all of the file.
    const saved = json.extensions?.[CLUSTERS] as Json | undefined, listed = (saved?.meshes ?? []) as Json[];
    const clusters = (saved?.version === CLUSTERS_VERSION ? listed : []).filter((m) => typeof m.key === "string" && views[m.bufferView])
        .map(({ key, bufferView }): KeptClusters => ({ key, list: new Uint32Array(views[bufferView].slice().buffer, 0, views[bufferView].length >> 2) }));
    if (listed.length > 0) for (const { geometry } of meshes.flatMap((m) => m.primitives)) geometry.prepared = true;
    return { nodes, order, meshes, skins, clips, materials, unread, ...(clusters.length > 0 && { clusters }) };
}

function srgb(v: number): number {
    return v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
}

type Picture = (info: Json | undefined, space: "srgb" | "linear") => Promise<Texture3D | undefined>;

/** Where a picture lies: which set of coordinates, and what is done to them. */
export interface Place { set: number; offset: [number, number]; scale: [number, number]; rotation: number }

function placeOf(info: Json): Place {
    const { texCoord, offset, scale, rotation } = (info.extensions?.KHR_texture_transform ?? {}) as Json;
    return { set: texCoord ?? info.texCoord ?? 0, offset: offset ?? [0, 0], scale: scale ?? [1, 1], rotation: rotation ?? 0 };
}

/** `uv` as KHR_texture_transform has it. */
function placed(uv: Float32Array, { offset, scale, rotation }: Place): Float32Array {
    const cos = Math.cos(rotation), sin = Math.sin(rotation), out = new Float32Array(uv.length);
    for (let i = 0; i < uv.length; i += 2) {
        const u = uv[i] * scale[0], v = uv[i + 1] * scale[1];
        out[i] = cos * u + sin * v + offset[0];
        out[i + 1] = cos * v - sin * u + offset[1];
    }
    return out;
}

/** A material, and the one or two places its pictures lie in: the mesh's uvs, and its second ones. */
async function readMaterial(m: Json, texture: Picture, unread: string[]): Promise<{ material: LitMaterial3D; places: Place[] }> {
    const pbr = (m.pbrMetallicRoughness ?? {}) as Json, ext = (m.extensions ?? {}) as Json;
    const maps: Json = {};
    // What says a direction goes by the mesh's own uvs, which say which way it runs.
    const bound = [m.normalTexture, ext.KHR_materials_anisotropy?.anisotropyTexture, pbr.baseColorTexture, pbr.metallicRoughnessTexture, m.emissiveTexture, m.occlusionTexture].find((info) => info);
    const places: Place[] = bound ? [placeOf(bound)] : [];
    if (bound) {
        const { offset, scale, rotation } = places[0];
        if (offset.some((v) => v !== 0)) maps.offset = offset;
        if (scale.some((v) => v !== 1)) maps.repeat = scale;
        if (rotation) maps.rotation = (rotation * 180) / Math.PI;
    }
    const picture = async (info: Json | undefined, space: "srgb" | "linear", own = false): Promise<Texture3D | undefined> => {
        const out = await texture(info, space);
        if (!out) return undefined;
        const place = placeOf(info!), key = JSON.stringify(place);
        let at = places.findIndex((p) => JSON.stringify(p) === key);
        if (at < 0 && places.length < (own ? 1 : 2)) at = places.push(place) - 1;
        if (at < 0 || (own && at > 0)) {
            if (!unread.includes(APART)) unread.push(APART);
            return out;
        }
        if (at > 0) (out as ModelTexture).second = true;
        return out;
    };
    const map = async (key: keyof MaterialMaps3D, info: Json | undefined, space: "srgb" | "linear" = "linear") => {
        const t = await picture(info, space);
        if (t) maps[key] = t;
        return t !== undefined;
    };

    const [r, g, b, a] = (pbr.baseColorFactor ?? [1, 1, 1, 1]) as number[];
    const out: Json = { fill: linear([r, g, b]), maps };
    if (m.alphaMode === "BLEND") Object.assign(out, { transparent: true, opacity: a });
    else if (m.alphaMode === "MASK") Object.assign(out, { alphaTest: m.alphaCutoff ?? 0.5 });
    if (m.doubleSided) out.faces = "both";
    await map("color", pbr.baseColorTexture, "srgb");
    if (ext.KHR_materials_unlit) return { material: { lighting: { type: "unlit" }, ...out }, places };

    out.roughness = pbr.roughnessFactor ?? 1;
    out.metalness = pbr.metallicFactor ?? 1;
    const relief: Json = {};
    if (await map("roughness", pbr.metallicRoughnessTexture)) maps.metalness = maps.roughness;
    if (await map("normal", m.normalTexture)) relief.normal = m.normalTexture.scale ?? 1;
    if (await map("occlusion", m.occlusionTexture)) relief.occlusion = m.occlusionTexture.strength ?? 1;
    if (Object.keys(relief).length > 0) out.relief = relief;
    const glow = (m.emissiveFactor ?? [0, 0, 0]) as number[];
    if (glow.some((v) => v > 0)) {
        Object.assign(out, { emission: linear(glow), emissionStrength: ext.KHR_materials_emissive_strength?.emissiveStrength ?? 1 });
        await map("emission", m.emissiveTexture, "srgb");
    }

    const { KHR_materials_clearcoat: coat, KHR_materials_transmission: through, KHR_materials_ior: ior, KHR_materials_volume: volume } = ext;
    const { KHR_materials_sheen: sheen, KHR_materials_anisotropy: brushed, KHR_materials_iridescence: film } = ext;
    if (ior) out.ior = Math.max(1, ior.ior ?? 1.5);
    if (coat?.clearcoatFactor) out.coat = { amount: coat.clearcoatFactor, roughness: coat.clearcoatRoughnessFactor ?? 0 };
    if (through?.transmissionFactor) {
        out.glass = { amount: through.transmissionFactor, thickness: volume?.thicknessFactor ?? 0 };
        // Without a distance, light never takes the colour.
        if (volume?.attenuationColor && volume.attenuationDistance) Object.assign(out.glass, { tint: linear(volume.attenuationColor), tintDepth: volume.attenuationDistance });
    }
    // The textures of a coat's, glass's, sheen's and film's amounts are not read: their factors are.
    if ((sheen?.sheenColorFactor as number[] | undefined)?.some((v) => v > 0)) out.sheen = { color: linear(sheen.sheenColorFactor), roughness: sheen.sheenRoughnessFactor ?? 0 };
    if (brushed?.anisotropyStrength) {
        // Counted towards the top of a picture, which is where a file's v is 0.
        out.brushed = { amount: brushed.anisotropyStrength, angle: 0 - ((brushed.anisotropyRotation ?? 0) * 180) / Math.PI, map: await picture(brushed.anisotropyTexture, "linear", true) };
    }
    if (film?.iridescenceFactor) {
        out.film = {
            amount: film.iridescenceFactor,
            ior: film.iridescenceIor ?? 1.3,
            thickness: [film.iridescenceThicknessMinimum ?? 100, film.iridescenceThicknessMaximum ?? 400],
            map: await picture(film.iridescenceThicknessTexture, "linear", true),
        };
    }
    return { material: out as LitMaterial3D, places };
}

const APART = "a material whose pictures lie in more than two places";

/** Linear light as the gamma-encoded colour materials take. */
const linear = (rgb: number[]) => [...rgb.map(srgb), 1];

function identities(n: number): Float32Array {
    const out = new Float32Array(n * 16);
    for (let i = 0; i < n; i++) for (let k = 0; k < 4; k++) out[i * 16 + k * 5] = 1;
    return out;
}

/** A strip's or fan's triangles. */
function triangles(seq: ArrayLike<number>, fan: boolean): Uint32Array {
    const out: number[] = [];
    for (let i = 2; i < seq.length; i++) {
        if (fan) out.push(seq[0], seq[i - 1], seq[i]);
        else out.push(...(i % 2 ? [seq[i - 1], seq[i - 2], seq[i]] : [seq[i - 2], seq[i - 1], seq[i]]));
    }
    return Uint32Array.from(out);
}

function segments(seq: ArrayLike<number>, loop: boolean): Uint32Array {
    const out: number[] = [];
    for (let i = 1; i < seq.length; i++) out.push(seq[i - 1], seq[i]);
    if (loop && seq.length > 1) out.push(seq[seq.length - 1], seq[0]);
    return Uint32Array.from(out);
}

function boundsOfJoints(position: ArrayLike<number>, joints: Uint16Array, weights: Float32Array): Float32Array {
    let count = 0;
    for (const j of joints) count = Math.max(count, j + 1);
    const out = new Float32Array(count * 6);
    for (let i = 0; i < count; i++) {
        out.fill(Infinity, i * 6, i * 6 + 3);
        out.fill(-Infinity, i * 6 + 3, i * 6 + 6);
    }
    for (let v = 0; v < joints.length / 4; v++) {
        for (let k = 0; k < 4; k++) {
            if (weights[v * 4 + k] === 0) continue;
            const at = joints[v * 4 + k] * 6;
            for (let c = 0; c < 3; c++) {
                const p = position[v * 3 + c];
                out[at + c] = Math.min(out[at + c], p);
                out[at + 3 + c] = Math.max(out[at + 3 + c], p);
            }
        }
    }
    return out;
}

/** A column-major matrix as translation, rotation and scale. */
function decompose(m: readonly number[]): { position: number[]; rotation: number[]; scale: number[] } {
    const scale = [0, 4, 8].map((c) => Math.hypot(m[c], m[c + 1], m[c + 2]));
    const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
    if (det < 0) scale[0] = -scale[0];
    const r = (row: number, col: number) => m[col * 4 + row] / (scale[col] || 1);
    const trace = r(0, 0) + r(1, 1) + r(2, 2);
    let q: number[];
    if (trace > 0) {
        const s = 2 * Math.sqrt(trace + 1);
        q = [(r(2, 1) - r(1, 2)) / s, (r(0, 2) - r(2, 0)) / s, (r(1, 0) - r(0, 1)) / s, s / 4];
    } else if (r(0, 0) > r(1, 1) && r(0, 0) > r(2, 2)) {
        const s = 2 * Math.sqrt(1 + r(0, 0) - r(1, 1) - r(2, 2));
        q = [s / 4, (r(0, 1) + r(1, 0)) / s, (r(0, 2) + r(2, 0)) / s, (r(2, 1) - r(1, 2)) / s];
    } else if (r(1, 1) > r(2, 2)) {
        const s = 2 * Math.sqrt(1 + r(1, 1) - r(0, 0) - r(2, 2));
        q = [(r(0, 1) + r(1, 0)) / s, s / 4, (r(1, 2) + r(2, 1)) / s, (r(0, 2) - r(2, 0)) / s];
    } else {
        const s = 2 * Math.sqrt(1 + r(2, 2) - r(0, 0) - r(1, 1));
        q = [(r(0, 2) + r(2, 0)) / s, (r(1, 2) + r(2, 1)) / s, s / 4, (r(1, 0) - r(0, 1)) / s];
    }
    return { position: [m[12], m[13], m[14]], rotation: q, scale };
}

/** A translation, rotation and scale as a column-major matrix, into `out` at `at`. */
export function compose(p: ArrayLike<number>, q: ArrayLike<number>, s: ArrayLike<number>, out: Float32Array, at = 0): void {
    const [x, y, z, w] = [q[0], q[1], q[2], q[3]];
    out[at] = (1 - 2 * (y * y + z * z)) * s[0];
    out[at + 1] = 2 * (x * y + z * w) * s[0];
    out[at + 2] = 2 * (x * z - y * w) * s[0];
    out[at + 3] = 0;
    out[at + 4] = 2 * (x * y - z * w) * s[1];
    out[at + 5] = (1 - 2 * (x * x + z * z)) * s[1];
    out[at + 6] = 2 * (y * z + x * w) * s[1];
    out[at + 7] = 0;
    out[at + 8] = 2 * (x * z + y * w) * s[2];
    out[at + 9] = 2 * (y * z - x * w) * s[2];
    out[at + 10] = (1 - 2 * (x * x + y * y)) * s[2];
    out[at + 11] = 0;
    out[at + 12] = p[0];
    out[at + 13] = p[1];
    out[at + 14] = p[2];
    out[at + 15] = 1;
}

function instancesOf(at: Record<string, number>, floats: (i: number) => Float32Array): Float32Array {
    const t = at.TRANSLATION === undefined ? undefined : floats(at.TRANSLATION);
    const r = at.ROTATION === undefined ? undefined : floats(at.ROTATION);
    const s = at.SCALE === undefined ? undefined : floats(at.SCALE);
    const n = t ? t.length / 3 : r ? r.length / 4 : s ? s.length / 3 : 0;
    const out = new Float32Array(n * 16);
    for (let i = 0; i < n; i++) {
        compose(t ? t.subarray(i * 3) : [0, 0, 0], r ? r.subarray(i * 4) : [0, 0, 0, 1], s ? s.subarray(i * 3) : [1, 1, 1], out, i * 16);
    }
    return out;
}

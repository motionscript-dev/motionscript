// What a host asks of a recorded 3D scene besides a picture of it.

import { multiply4, transformBox3, transformMatrix4, unionBox3, type Box3, type BufferGeometry3D, type Material3D, type Matrix4, type ModelInfo3D, type Scene3D, type Solid } from "@motionscript/core";
import { glbOf, type GlbFile } from "../r3d/glb";
import { assetKey, type Decoded } from "../adapter/driver";
import type { GlbHost, Pixels } from "../r3d/glb-pictures";
import { meshKey } from "../r3d/model";
import type { WgpuStorageAdapter } from "./storage";

export interface SceneGlbOptions {
    /** Places in `scene.ops()` to leave out. */
    omit?: ReadonlySet<number>;
    /** Writes pictures, and measures how UVs lie. Without it the file has no pictures. */
    pictures?: Omit<GlbHost, "image">;
}

/** A solid as buffers, its named parts apart; `null` where it could not be built. Its modeler must be loaded, as it is once a frame that draws it is ready. */
export function solidMesh(solid: Solid, storage: WgpuStorageAdapter): BufferGeometry3D | null {
    return storage.solids.mesh(solid.faced(), "", []);
}

/** The scene's meshes as a GLB file, each named part with a material of its own. */
export function sceneGlb(scene: Scene3D, storage: WgpuStorageAdapter, { omit, pictures }: SceneGlbOptions = {}): GlbFile {
    const read = new Map<string, Pixels | null>();
    const image = (src: string) => {
        const key = assetKey(src);
        if (!read.has(key)) read.set(key, straight(storage.images.get(key)?.bitmap));
        return read.get(key)!;
    };
    return glbOf(scene, { omit, solid: (solid) => solidMesh(solid, storage), pictures: pictures && { ...pictures, image } });
}

/** Of a host's own decoder; a page's bitmap has no pixels to read. */
function straight(bitmap: Decoded["bitmap"] | undefined): Pixels | null {
    if (!bitmap || !("data" in bitmap)) return null;
    const { width, height } = bitmap;
    const data = Uint8Array.from(bitmap.data);
    for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3];
        if (a > 0 && a < 255) for (let c = i; c < i + 3; c++) data[c] = Math.min(255, Math.round((data[c] * 255) / a));
    }
    return { width, height, data };
}

/** A model file's size at rest, where a skinned mesh stands as its first joint holds it, and its parts' materials; `null` until it has loaded. */
export function modelInfo3D(src: string, storage: WgpuStorageAdapter): ModelInfo3D | null {
    const file = storage.model(src);
    if (!file) return null;
    const materials: Record<string, Material3D> = {};
    // A model's `parts` reaches a part by name alone, so what has none is given one nothing else asks for.
    file.nodes.forEach((node, i) => {
        if (node.mesh === undefined) return;
        const used = new Set(file.meshes[node.mesh].primitives.map((primitive) => primitive.material));
        if (used.size === 1) {
            node.name ??= `review:node:${i}`;
            materials[node.name] = file.materials[[...used][0]].material;
        } else {
            for (const k of used) {
                const own = file.materials[k];
                own.name ??= `review:material:${k}`;
                materials[own.name] = own.material;
            }
        }
    });
    const world: Matrix4[] = [];
    for (const i of file.order) {
        const { parent, position: p, rotation: q, scale: s } = file.nodes[i];
        const local = transformMatrix4({ position: { x: p[0], y: p[1], z: p[2] }, quaternion: { x: q[0], y: q[1], z: q[2], w: q[3] }, scale: { x: s[0], y: s[1], z: s[2] } }, null);
        world[i] = parent >= 0 && world[parent] ? multiply4(world[parent], local) : local;
    }
    let bounds: Box3 | null = null;
    for (const i of file.order) {
        const node = file.nodes[i];
        if (node.mesh === undefined) continue;
        const skin = node.skin === undefined ? undefined : file.skins[node.skin];
        const held = skin && world[skin.joints[0]] ? multiply4(world[skin.joints[0]], matrixAt(skin.inverse, 0)) : null;
        for (const { geometry } of file.meshes[node.mesh].primitives) {
            const box = boxOf(geometry.position);
            const copies = held && geometry.skin ? [held]
                : node.instances ? Array.from({ length: node.instances.length / 16 }, (_, k) => multiply4(world[i], matrixAt(node.instances!, k)))
                    : [world[i]];
            for (const at of copies) bounds = unionBox3(bounds, transformBox3(box, at));
        }
    }
    type Node = (typeof file.nodes)[number];
    const moves = (node: Node) => node.skin !== undefined || node.instances !== undefined;
    const nameOf = (node: Node, material: number) => [node.name, file.meshes[node.mesh!].name, file.materials[material].name].find((n) => n !== undefined && Object.hasOwn(materials, n));
    const meshes = () => file.order.flatMap((i) => {
        const node = file.nodes[i];
        if (node.mesh === undefined || moves(node)) return [];
        return file.meshes[node.mesh].primitives.flatMap(({ geometry, kind, material }, j) => {
            const name = nameOf(node, material);
            return kind === "mesh" && name !== undefined ? [{ name, key: meshKey(i, j), mesh: geometry, world: world[i] }] : [];
        });
    });
    const moved = file.nodes.flatMap((node) => (node.mesh !== undefined && moves(node) ? file.meshes[node.mesh].primitives.flatMap(({ material }) => nameOf(node, material) ?? []) : []));
    return { bounds, materials, meshes, moved: [...new Set(moved)] };
}

const matrixAt = (list: Float32Array, index: number) => [...list.subarray(index * 16, index * 16 + 16)] as unknown as Matrix4;

function boxOf(position: ArrayLike<number>): Box3 {
    const min = { x: Infinity, y: Infinity, z: Infinity }, max = { x: -Infinity, y: -Infinity, z: -Infinity };
    for (let i = 0; i + 2 < position.length; i += 3) {
        min.x = Math.min(min.x, position[i]); max.x = Math.max(max.x, position[i]);
        min.y = Math.min(min.y, position[i + 1]); max.y = Math.max(max.y, position[i + 1]);
        min.z = Math.min(min.z, position[i + 2]); max.z = Math.max(max.z, position[i + 2]);
    }
    return { min, max };
}

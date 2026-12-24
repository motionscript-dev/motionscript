import {
    backdropParts3D, Fills, Graphics2D, isViewport3D, multiply4, partsBounds3D, reviewScene3D, sceneParts3D, transformBox3, transformMatrix4, unionBox3, unshapedKinds3D,
    type Box3, type CameraData3D, type Canvas2D, type FrameSpec, type Material3D, type Matrix4, type ModelInfo3D, type Registry, type SceneLook3D, type ScenePart3D, type Viewport3D,
} from '@motionscript/core';
import { sceneGlb, solidMesh, type GlbFile, type HostRenderContext, type WgpuStorageAdapter } from '@motionscript/renderer';
import type { LiveFrame } from '@motionscript/runtime';
import { encodePng, measureUvs, unpremultiply } from '@motionscript/renderer-native';
import { EngineError } from '../errors.js';

/** Straight-alpha RGBA8 rows, top to bottom. */
export interface ServerPicture {
    width: number;
    height: number;
    data: Uint8Array;
}

export interface ServerStage3DOptions {
    /** The document the stage is in: the object, or its JSON text. Defaults to the entry's `default` project. */
    document?: unknown;
    /** A 3D node type to stand on a stage of its own at its defaults, instead of a stage of the document's (whose theme it still takes). */
    component?: string;
    /** The id of the 3D stage. Needed only when the frame draws several. */
    stage?: string;
    /** Default `'last'`. */
    frame?: number | 'first' | 'last';
}

export interface ServerStage3DRender {
    look: SceneLook3D;
    width: number;
    height: number;
    /** Defaults to the stage's own. */
    camera?: CameraData3D;
    /** Only what is inside these nodes. */
    nodes?: readonly string[];
    /** Parts to leave out, by {@link ScenePart3D.op}. */
    omit?: readonly number[];
    /** `real` only: no fog, lens blur, sky or fill behind the model. */
    plain?: boolean;
    /** Default `true`. Off for a picture whose exact colours are read back. */
    antialias?: boolean;
}

/** A 3D stage at one frame, measured, and drawn as often as asked: in another look, from another camera, in part. */
export interface ServerStage3D {
    id: string;
    frame: number;
    totalFrames: number;
    /** Its box, in the document's pixels. */
    width: number;
    height: number;
    camera: CameraData3D | null;
    parts: readonly ScenePart3D[];
    /** Places in `parts` that look like a set (a ground, a tabletop, a backdrop) and not the model. A guess from their sizes. */
    backdrops: readonly number[];
    /** Around the model: every part but {@link backdrops}. `null` when nothing in it can be measured. */
    bounds: Box3 | null;
    /** Kinds of drawable only the `real` look shows: sprites, particles, volumes. */
    unshaped: readonly string[];
    /** Pictures are drawn one at a time: await each. `parts` and `normals` are drawn on black, which no part is. */
    render(options: ServerStage3DRender): Promise<ServerPicture>;
    /**
     * Its meshes as a GLB file for another 3D program: solids and raw geometry, each named part with a material of its
     * own and its pictures. `left` says what the format has no word for: model files, lines, sprites and particles, and of
     * a material its layers, mirror, noise, relief, projected pictures, gradients and shaders.
     */
    glb(options?: { omit?: readonly number[] }): GlbFile;
}

const GLB_PICTURES = {
    png: ({ data, width, height }: ServerPicture) => encodePng(data, width, height),
    measure: measureUvs,
};

/** The document `component` is reviewed in. */
export function componentDocument(registry: Registry, component: string, theme: unknown): unknown {
    const dimension = registry.node(component)?.descriptor.dimension;
    if (dimension !== '3d' && dimension !== '2d') {
        throw new EngineError('INVALID_OPTION', dimension ? `"${component}" is an audio node: it has nothing to look at.` : `This engine has no node type "${component}".`);
    }
    const size = { width: 960, height: 540 };
    const stage = dimension === '3d' ? [
        { id: 'stage', type: 'canvas3d', parentId: null, layerOrder: 0, props: size },
        { id: component, type: component, parentId: 'stage', layerOrder: 0, props: {} },
    ] : [{ id: component, type: component, parentId: null, layerOrder: 0, props: {} }];
    return {
        kind: 'project', name: component, fps: 30, viewport: size, ...(theme ? { theme } : {}),
        tracks: [{ id: 'component', duration: 1, clip: { kind: 'composition', duration: 1, nodes: stage, commands: [] } }],
    };
}

/** Every 3D stage drawn inside `root`. */
export function stagesIn(root: object): Viewport3D[] {
    const inside = [...((root as { _allChildren?: Iterable<object> })._allChildren ?? [])].flatMap(stagesIn);
    return isViewport3D(root) ? [root, ...inside] : inside;
}

/** The frame's 3D stage called `wanted`, or its only one. */
function findStage(live: LiveFrame, wanted: string | undefined, frame: number): { node: Viewport3D; canvas: Canvas2D } {
    const found = live.canvases.flatMap((canvas) => stagesIn(canvas).map((node) => ({ node, canvas })));
    const names = found.map(({ node }) => `"${node.id}"`).join(', ');
    if (found.length === 0) throw new EngineError('INVALID_OPTION', `Frame ${frame} draws no 3D stage.`);
    if (wanted === undefined) {
        if (found.length > 1) throw new EngineError('INVALID_OPTION', `Frame ${frame} draws ${found.length} 3D stages: ${names}. Name one.`);
        return found[0];
    }
    const match = found.find(({ node }) => node.id === wanted);
    if (!match) throw new EngineError('INVALID_OPTION', `Frame ${frame} draws no 3D stage "${wanted}". It has ${names}.`);
    return match;
}

/** `node` of a live frame as a {@link ServerStage3D} drawn on `context`. */
export function openStage(live: LiveFrame, context: HostRenderContext, storage: WgpuStorageAdapter, wanted: string | undefined, at: { frame: number; totalFrames: number }): ServerStage3D {
    const { node, canvas } = findStage(live, wanted, at.frame);
    const scene = live.themed(canvas, () => node._scene3D());
    if (!scene) throw new EngineError('INVALID_OPTION', `The 3D stage "${node.id}" is empty at frame ${at.frame}.`);
    const models = memo((src) => modelInfo((storage as WgpuStorageAdapter & ModelStore).model?.(src) ?? null));
    // The stage's own drawings (its grid) stand outside every node.
    const all = sceneParts3D(scene, { models, solids: (solid) => solidMesh(solid, storage)?.position });
    const parts = all.filter((part) => part.nodes.length > 0);
    const grid = all.filter((part) => part.nodes.length === 0).map((part) => part.op);
    const backdrops = backdropParts3D(parts);
    const box = node.layoutBounds;
    return {
        id: node.id,
        ...at,
        width: box?.width ?? 0,
        height: box?.height ?? 0,
        camera: scene.cameraDescriptor(),
        parts,
        backdrops: backdrops.map((part) => parts.indexOf(part)),
        bounds: partsBounds3D(parts.filter((part) => !backdrops.includes(part))),
        unshaped: unshapedKinds3D(scene),
        async render({ look, width, height, camera, nodes, omit = [], plain, antialias = true }) {
            const drawn = reviewScene3D(scene, { look, camera, nodes, plain, models, omit: new Set(look === 'real' && !plain ? omit : [...omit, ...grid]) });
            drawn._recordedBy(node, node._simPast());
            const behind = look !== 'real' ? [] : plain ? ['#ffffff'] : [...fillOf(live.canvases[live.canvases.length - 1]), ...fillOf(node)];
            context.setSize({ width, height });
            await live.redraw((ctx) => live.themed(canvas, () => {
                ctx.begin({ id: 'review', rects: {}, elapsed: scene.elapsed ?? 0, recorded: scene.elapsed ?? 0, dt: 0, velocity: { x: 0, y: 0 }, direction: 0, speed: 0, angularVelocity: 0, scaleVelocity: 0 });
                const ground = look === 'clay' || look === 'wireframe' ? ['#ffffff'] : behind;
                ctx.draw(new Graphics2D().rect({ width, height }).fill([...ground, ...Fills.canvas3D(drawn, { antialias, maxPixelRatio: 1 })] as never));
                ctx.end();
            }));
            return { width, height, data: unpremultiply(await context.readPixels()) };
        },
        glb: ({ omit = [] } = {}) => live.themed(canvas, () => sceneGlb(scene, storage, { omit: new Set([...omit, ...grid]), pictures: GLB_PICTURES })),
    };
}

const fillOf = (node: object) => [...((node as { fill?: Iterable<never> }).fill ?? [])];

function memo<T>(read: (src: string) => T): (src: string) => T {
    const known = new Map<string, T>();
    return (src) => {
        if (!known.has(src)) known.set(src, read(src));
        return known.get(src)!;
    };
}

/** The renderer's own read of a model, which its declared types leave out. Without it a model draws but has no known size. */
interface ModelStore {
    model?(src: string): ModelFile | null;
}

interface ModelFile {
    nodes: { name?: string; parent: number; position: number[]; rotation: number[]; scale: number[]; mesh?: number; skin?: number; instances?: Float32Array }[];
    /** Parents before children. */
    order: number[];
    meshes: { primitives: { material: number; geometry: { position: ArrayLike<number>; skin?: unknown } }[] }[];
    materials: { name?: string; material: Material3D }[];
    skins: { joints: number[]; inverse: Float32Array }[];
}

/** At rest: a skinned mesh stands where its first joint holds it. */
function modelInfo(file: ModelFile | null): ModelInfo3D | null {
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
    return { bounds, materials };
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

export function frameSpecOf(frame: number | 'first' | 'last'): FrameSpec {
    return typeof frame === 'number' ? { kind: 'frame', frame } : { kind: frame };
}

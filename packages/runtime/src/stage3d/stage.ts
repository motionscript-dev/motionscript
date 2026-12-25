import {
    backdropParts3D, Fills, Graphics2D, isViewport3D, partColors3D, partGeometry3D, partsBounds3D, reviewScene3D, sceneParts3D, unshapedKinds3D,
    type Box3, type BufferGeometry3D, type CameraData3D, type Canvas2D, type Material3D, type MaterialParts3D, type ModelInfo3D, type PartGeometry3D, type Registry, type Scene3D, type SceneLook3D, type ScenePart3D,
    type SceneLookups3D, type Solid, type Viewport3D,
} from "@motionscript/core";
import type { LiveFrame } from "../frame-loop";
import { Stage3DError } from "./error";

/** Straight-alpha RGBA8 rows, top to bottom. */
export interface StagePicture3D {
    width: number;
    height: number;
    data: Uint8Array;
}

/** What a platform draws a stage's pictures on, and what its renderer read of the files in it. */
export interface StageHost3D {
    /** What the next {@link LiveFrame.redraw} draws, in pixels. */
    setSize(size: { width: number; height: number }): void;
    /** The frame last drawn. */
    read(): StagePicture3D | Promise<StagePicture3D>;
    model(src: string): ModelInfo3D | null;
    solid(solid: Solid): BufferGeometry3D | null;
}

export interface StageRender3D {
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
    /** `real` only: what the part at an `op` is drawn in instead of its own. */
    materials?: ReadonlyMap<number, { material: Material3D; parts?: MaterialParts3D }>;
    /** Default `true`. Off for a picture whose exact colours are read back. */
    antialias?: boolean;
}

/** A 3D stage at one frame, measured, and drawn as often as asked: in another look, from another camera, in part. */
export interface Stage3D {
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
    render(options: StageRender3D): Promise<StagePicture3D>;
    /** Whose each colour of the `parts` look is, drawn with the same `omit`. */
    colours(omit?: readonly number[]): ReturnType<typeof partColors3D>;
    /** What the part at `op` is made of and where it stands; `null` for what has no surface. */
    geometry(op: number): PartGeometry3D | null;
    /** What is known of a model file by its descriptor's `src`. */
    model(src: string): ModelInfo3D | null;
}

/** A stage with what a platform needs to read more of it. */
export interface OpenStage3D {
    stage: Stage3D;
    scene: Scene3D;
    /** What draws outside every node: the stage's own grid. By place in `scene.ops()`. */
    own: readonly number[];
    /** Runs `body` in the theme the stage draws in. */
    themed<T>(body: () => T): T;
}

/** The document `component` stands in to be looked at by itself, at its defaults. */
export function componentStageDocument(registry: Registry, component: string, theme?: unknown): unknown {
    const dimension = registry.node(component)?.descriptor.dimension;
    if (dimension !== "3d" && dimension !== "2d") {
        throw new Stage3DError(dimension ? `"${component}" is an audio node: it has nothing to look at.` : `This engine has no node type "${component}".`, "INVALID_OPTION");
    }
    const size = { width: 960, height: 540 };
    const nodes = dimension === "3d" ? [
        { id: "stage", type: "canvas3d", parentId: null, layerOrder: 0, props: size },
        { id: component, type: component, parentId: "stage", layerOrder: 0, props: {} },
    ] : [{ id: component, type: component, parentId: null, layerOrder: 0, props: {} }];
    return {
        kind: "project", name: component, fps: 30, viewport: size, ...(theme ? { theme } : {}),
        tracks: [{ id: "component", duration: 1, clip: { kind: "composition", duration: 1, nodes, commands: [] } }],
    };
}

/** The 3D stage `wanted` of a live frame, or its only one. */
export function openStage3D(live: LiveFrame, host: StageHost3D, wanted?: string): OpenStage3D {
    const { node, canvas } = findStage(live, wanted);
    const scene = live.themed(canvas, () => node._scene3D());
    if (!scene) throw new Stage3DError(`The 3D stage "${node.id}" is empty at frame ${live.frame}.`, "INVALID_OPTION");
    const models = memo((src) => host.model(src));
    const solids: SceneLookups3D["solids"] = (solid) => host.solid(solid)?.position;
    const all = sceneParts3D(scene, { models, solids });
    const parts = all.filter((part) => part.nodes.length > 0);
    const own = all.filter((part) => part.nodes.length === 0).map((part) => part.op);
    const backdrops = backdropParts3D(parts);
    const box = node.layoutBounds;
    const stage: Stage3D = {
        id: node.id,
        frame: live.frame,
        totalFrames: live.totalFrames,
        width: box?.width ?? 0,
        height: box?.height ?? 0,
        camera: scene.cameraDescriptor(),
        parts,
        backdrops: backdrops.map((part) => parts.indexOf(part)),
        bounds: partsBounds3D(parts.filter((part) => !backdrops.includes(part))),
        unshaped: unshapedKinds3D(scene),
        async render({ look, width, height, camera, nodes, omit = [], plain, materials, antialias = true }) {
            const drawn = reviewScene3D(scene, { look, camera, nodes, plain, models, materials, omit: new Set(look === "real" && !plain ? omit : [...omit, ...own]) });
            drawn._recordedBy(node, node._simPast());
            const behind = look !== "real" ? [] : plain ? ["#ffffff"] : [...fillOf(live.canvases[live.canvases.length - 1]), ...fillOf(node)];
            const ground = look === "clay" || look === "wireframe" ? ["#ffffff"] : behind;
            host.setSize({ width, height });
            await live.redraw((ctx) => live.themed(canvas, () => {
                ctx.begin({ id: "review", rects: {}, elapsed: scene.elapsed ?? 0, recorded: scene.elapsed ?? 0, dt: 0, velocity: { x: 0, y: 0 }, direction: 0, speed: 0, angularVelocity: 0, scaleVelocity: 0 });
                ctx.draw(new Graphics2D().rect({ width, height }).fill([...ground, ...Fills.canvas3D(drawn, { antialias, maxPixelRatio: 1 })] as never));
                ctx.end();
            }));
            return host.read();
        },
        colours: (omit = []) => partColors3D(scene, { models, omit: new Set([...omit, ...own]) }),
        model: models,
        geometry: (op) => {
            const part = partGeometry3D(scene, op, { solids });
            return part?.solid ? { ...part, mesh: host.solid(part.solid) } : part;
        },
    };
    return { stage, scene, own, themed: (body) => live.themed(canvas, body) };
}

function findStage(live: LiveFrame, wanted: string | undefined): { node: Viewport3D; canvas: Canvas2D } {
    const { frame } = live;
    const found = live.canvases.flatMap((canvas) => stagesIn(canvas).map((node) => ({ node, canvas })));
    const names = found.map(({ node }) => `"${node.id}"`).join(", ");
    if (found.length === 0) throw new Stage3DError(`Frame ${frame} draws no 3D stage.`, "INVALID_OPTION");
    if (wanted === undefined) {
        if (found.length > 1) throw new Stage3DError(`Frame ${frame} draws ${found.length} 3D stages: ${names}. Name one.`, "INVALID_OPTION");
        return found[0];
    }
    const match = found.find(({ node }) => node.id === wanted);
    if (!match) throw new Stage3DError(`Frame ${frame} draws no 3D stage "${wanted}". It has ${names}.`, "INVALID_OPTION");
    return match;
}

function stagesIn(root: object): Viewport3D[] {
    const inside = [...((root as { _allChildren?: Iterable<object> })._allChildren ?? [])].flatMap(stagesIn);
    return isViewport3D(root) ? [root, ...inside] : inside;
}

const fillOf = (node: object) => [...((node as { fill?: Iterable<never> }).fill ?? [])];

function memo<T>(read: (src: string) => T): (src: string) => T {
    const known = new Map<string, T>();
    return (src) => {
        if (!known.has(src)) known.set(src, read(src));
        return known.get(src)!;
    };
}

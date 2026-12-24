import { cameraOrbit, lerpColor3D, resolveColor3D } from "@/attributes/render3d/orbit";
import type { Color, NormalizedColor } from "@/attributes/shape/fill/color/parser";
import { Fills } from "@/attributes/shape/fill/chain";
import type { FillResolved } from "@/attributes/shape/fill/union";
import { gridGeometry3D, type Grid3DOptions } from "@/components/builtins/three/grid-geometry3d";
import type { BufferGeometry3D } from "@/render3d/geometry";
import { Graphics3D } from "@/render3d/graphics3d";
import { warmCanvas3D } from "@/render3d/resources";
import { resolveShadows3D, type Shadows3D, type ToneMapping3D } from "@/render3d/scene-settings";
import { Scene3D } from "@/render3d/scene3d";
import type { Canvas3DFillResolved } from "@/attributes/shape/fill/implementations/canvas3d";
import { isSurfaceTexture3D, resolveSurfaceSource } from "@/render3d/texture";
import { forEachTexture3D } from "@/render3d/walk";
import type { Loader, LoadTask, RenderContext2D, Type, Values } from "@/components/factory/api";
import { commandsFor } from "@/components/factory/commands-for";
import { Types } from "@/components/factory/types";
import { internalsOf } from "@/components/factory/views";
import * as Corners from "@/components/modules/corners";
import * as Paint from "@/components/modules/paint";
import { environmentData, environmentEntry, environmentTo, environmentToFrame } from "@/components/modules/environment3d";
import { fogData, fogEntry, fogTo, fogToFrame } from "@/components/modules/fog3d";
import { lightsEntry, lightStage, lightTo, lightToFrame } from "@/components/modules/lights3d";
import { postData, postEntry, postTo, postToFrame } from "@/components/modules/post3d";

export { STAGE_ENVIRONMENT_DEFAULTS, STAGE_ENVIRONMENT_TYPES } from "@/components/modules/environment3d";
export { STAGE_FOG_DEFAULTS, STAGE_FOG_TYPES } from "@/components/modules/fog3d";
export { STAGE_LIGHT_DEFAULTS, STAGE_LIGHT_TYPES, stageRig } from "@/components/modules/lights3d";
export { STAGE_POST_DEFAULTS, STAGE_POST_TYPES } from "@/components/modules/post3d";
import { choice, optionalNumber, optionalVector3 } from "@/components/modules/three-entries";

/**
 * A viewport onto its 3D children, and everything scene-wide about them: the
 * camera, the lights, the air (fog) and the sky (environment), the floor grid
 * and the render settings. A child camera, light, fog or environment node still
 * takes over its part, as it always has; those nodes are deprecated.
 */

function color3D(initial: Color): Type<Color, NormalizedColor> {
    return Types.custom<Color, NormalizedColor>(initial, { resolve: resolveColor3D, lerp: lerpColor3D });
}

/** A quality by its name where it is one, so a host reads `true` as the quality it is; `false` stays false. */
function namedShadows(value: Shadows3D): Shadows3D {
    if (value === true) return "medium";
    if (typeof value !== "object" || value === null || value.enabled === false) return value;
    return Object.keys(value).every((key) => key === "quality" || key === "enabled") ? value.quality ?? "medium" : value;
}

export const state = {
    orbit: Types.number(35, { step: 1, unit: "°" }),
    elevation: Types.number(20, { min: -89, max: 89, step: 1, unit: "°" }),
    zoom: Types.number(12, { min: 0.01, step: 0.1 }),
    fov: Types.custom(45),
    /** Perspective, or orthographic: parallel rays, `frustumHeight` units tall. */
    projection: Types.oneOf(["perspective", "orthographic"] as const),
    frustumHeight: Types.number(10, { min: 0.01, step: 0.1 }),
    /** The point the camera looks at and orbits; the origin while unset. */
    target: optionalVector3("origin"),
    lights: lightsEntry(),
    /** The air. A fill list is its first solid colour, thickening from `fogNear` to `fogFar` away from the camera; empty is clear air. */
    fog: fogEntry(),
    fogNear: Types.number(8, { min: 0, step: 0.5 }),
    fogFar: Types.number(30, { min: 0, step: 0.5 }),
    /** The surroundings that light the scene and may show behind it. A fill list is an image fill's picture (a 360° panorama); empty is none. */
    environment: environmentEntry(),
    showGrid: Types.custom(false),
    gridSize: Types.custom(40),
    gridDivisions: Types.custom(40),
    gridMajorEvery: Types.custom(5),
    gridColor: color3D("#26292f"),
    gridMajorColor: color3D("#363a42"),
    showAxes: Types.custom(false),
    axisXColor: color3D("#c8404f"),
    axisZColor: color3D("#2f6fd0"),
    gridFade: Types.custom(0.55),
    gridFadeColor: color3D("#0b0d12"),
    maxPixelRatio: Types.custom(2),
    antialias: Types.custom(true),
    shadows: choice<Shadows3D>(false, ["off", "low", "medium", "high"], namedShadows),
    tone: choice<ToneMapping3D | undefined>(undefined, ["aces", "agx", "neutral", "reinhard", "cineon", "linear", "none"]),
    exposure: optionalNumber({ min: 0, step: 0.05 }),
    post: postEntry(),
    /** Motion blur on export, in degrees the shutter stays open per frame (180 is a film camera's), centred on the frame; 0 is none. Needs an export that samples each frame. */
    shutter: Types.number(0, { min: 0, max: 720, step: 15, unit: "°" }),
};

export const commands = commandsFor(state, {
    /** Swing the default camera: only the angles given move. */
    orbitTo: { args: ["orbit", "elevation", "zoom"] },
    lookTo: { args: ["target"] },
    /** Move one of the lights, by its place in the list: only the fields given move, each from where it stands. */
    lightTo: {
        args: lightTo.args,
        run: (timeline, s) => {
            const from = s.lights;
            const { light, ...fields } = timeline.args;
            return timeline.animate((t) => ({ lights: lightToFrame(from, light, fields, t) }));
        },
    },
    /** Move the fog's own fields: only those given, each from where it stands. */
    fogTo: {
        args: fogTo.args,
        run: (timeline, s) => {
            const from = s.fog;
            const fields = { ...timeline.args };
            return timeline.animate((t) => ({ fog: fogToFrame(from, fields, t) }));
        },
    },
    /** Move the environment's light, turn and blur: only those given. */
    environmentTo: {
        args: environmentTo.args,
        run: (timeline, s) => {
            const from = s.environment;
            const fields = { ...timeline.args };
            return timeline.animate((t) => ({ environment: environmentToFrame(from, fields, t) }));
        },
    },
    /** Move one of the post passes, by its place in the list: only the fields given. */
    postTo: {
        args: postTo.args,
        run: (timeline, s) => {
            const from = s.post;
            const { pass, ...fields } = timeline.args;
            return timeline.animate((t) => ({ post: postToFrame(from, pass, fields, t) }));
        },
    },
    exposureTo: { args: ["exposure"] },
});

type ViewState = Values<typeof state> & { readonly fill: FillResolved[] };

const loadThreeRuntime: LoadTask = async () => {
    await warmCanvas3D();
};

/**
 * The 3D runtime, warmed before the first frame, what `extend` draws and what
 * the state's `post` passes, `environment`, `fog` and `shadows` ask for: pass the `extend` your render hands
 * {@link draw}, so its textures, models and surfaces load before a frame needs
 * them, as a 3D child's own drawing does.
 */
export function load(loader: Loader, extend?: (scene: Scene3D) => void, s?: Pick<ViewState, "post"> & Partial<Pick<ViewState, "environment" | "fog" | "shadows">>): void {
    loader.task("three:runtime", loadThreeRuntime);
    const post = postData(s?.post);
    const sky = environmentData(s?.environment);
    const air = s?.fog && fogData(s.fog, 0, 0);
    const shadows = s && "shadows" in s ? (resolveShadows3D(s.shadows) ?? { enabled: false }) : null;
    if (!extend && post.length === 0 && !sky && !air && !shadows) return;
    const scene = new Scene3D();
    if (shadows) scene.shadows(shadows);
    if (post.length > 0) scene.post(post);
    extend?.(scene);
    if (sky && scene.environmentDescriptor() === null) scene.environment(sky);
    if (air && scene.fogDescriptor() === null) scene.fog(air);
    const fill: Canvas3DFillResolved = { type: "canvas3D", scene };
    loader.fill(fill);
}

const grids = new WeakMap<object, { readonly key: string; readonly geometry: BufferGeometry3D }>();

/**
 * Your 3D children's scene with this view's settings, its grid, and the default
 * camera and lights where the scene has none; `extend` draws more into it last.
 * `null` when there is nothing to show.
 */
export function scene(ctx: RenderContext2D, s: ViewState, extend?: (scene: Scene3D) => void): Scene3D | null {
    const scene = ctx.scene3D();
    const hasChildren = scene.ops().length > 0;
    const shadows = resolveShadows3D(s.shadows);
    if (shadows) scene.shadows(shadows);
    if (s.tone !== undefined || s.exposure !== undefined) scene.tone({ mapping: s.tone, exposure: s.exposure });
    const post = postData(s.post);
    if (post.length > 0) scene.post(post);
    const air = fogData(s.fog, s.fogNear, s.fogFar);
    if (air && scene.fogDescriptor() === null) scene.fog(air);
    const sky = environmentData(s.environment);
    if (sky && scene.environmentDescriptor() === null) scene.environment(sky);
    const fog = scene.fogDescriptor();
    if (fog && fog.color === undefined && fog.shader === undefined) {
        const base = firstSolid(s.fill);
        if (base !== undefined) scene.fog({ ...fog, color: base });
    }
    if (s.showGrid) {
        scene.draw(new Graphics3D().line({
            geometry: gridOf(internalsOf(ctx).host, s),
            segments: true,
            material: { type: "lineBasic", vertexColors: true, toneMapped: false },
        }));
    }
    // A sky shown behind the scene is something to see with nothing in it.
    if (!extend && scene.isEmpty() && !hasChildren && !scene.environmentDescriptor()?.background) return null;
    if (scene.cameraDescriptor() === null) {
        const place = { orbit: cameraOrbit(s.orbit), elevation: s.elevation, distance: s.zoom, ...(s.target ? { target: s.target } : {}) };
        if (s.projection === "orthographic") scene.orthographic({ ...place, frustumHeight: s.frustumHeight });
        else scene.perspective({ ...place, fov: s.fov });
    }
    if (!scene.ops().some((op) => op.kind === "light")) lightStage(scene, s.lights);
    extend?.(scene);
    return scene.isEmpty() ? null : scene;
}

/** The box painted, with the scene as its top fill layer. */
export function draw(ctx: RenderContext2D, s: ViewState & Parameters<typeof Paint.draw>[1] & Values<typeof Corners.state>, extend?: (scene: Scene3D) => void): void {
    const built = scene(ctx, s, extend);
    const internals = internalsOf(ctx);
    if (built && !internals.probing) {
        built.assertBalanced();
        built.under = topFill(s.fill);
        // A surface texture draws a detached 2D node: it renders in this node's scope.
        const host = internals.host as unknown as { attachDetached(node: object): void };
        forEachTexture3D(built, (texture) => {
            if (!isSurfaceTexture3D(texture)) return;
            const source = resolveSurfaceSource(texture.source);
            if (source.kind === "node") host.attachDetached(source.node);
        });
    }
    const fill = built ? [...s.fill, ...Fills.canvas3D(built, { maxPixelRatio: s.maxPixelRatio, antialias: s.antialias })] : s.fill;
    Paint.draw(ctx, s, Corners.rect(ctx.size, s), { fill: fill as never });
}

function gridOf(host: object, s: ViewState): BufferGeometry3D {
    const options: Grid3DOptions = {
        size: s.gridSize,
        divisions: Math.max(1, Math.round(s.gridDivisions)),
        majorEvery: Math.max(1, Math.round(s.gridMajorEvery)),
        minorColor: s.gridColor,
        majorColor: s.gridMajorColor,
        axisXColor: s.axisXColor,
        axisZColor: s.axisZColor,
        showAxes: s.showAxes,
        fadeTo: fadeColor(s),
        fade: s.gridFade,
    };
    const key = JSON.stringify(options);
    let kept = grids.get(host);
    if (kept?.key !== key) grids.set(host, kept = { key, geometry: gridGeometry3D(options) });
    return kept.geometry;
}

/** The grid fades into the first visible solid fill, so it melts into the background. */
function fadeColor(s: ViewState): Color {
    for (const layer of s.fill as unknown as readonly ({ type?: string; color?: unknown } | null)[]) {
        if (layer?.type !== "solid") continue;
        const color = layer.color;
        if (typeof color === "string") return color;
        if (Array.isArray(color) && (color[3] ?? 1) > 0) return color as Color;
    }
    return s.gridFadeColor;
}

/** What shows of the fill under the scene: its last layer that covers anything. */
function topFill(fill: readonly FillResolved[]): Scene3D["under"] {
    for (const layer of [...fill].reverse()) {
        const { type, color, opacity = 1, blend = "normal" } = (layer ?? {}) as { type?: string; color?: Color; opacity?: number; blend?: string };
        if (type === undefined || opacity <= 0 || (Array.isArray(color) && color[3] === 0)) continue;
        return type === "solid" && blend === "normal" ? { color, opacity } : { opacity };
    }
    return undefined;
}

function firstSolid(fill: readonly FillResolved[]): Color | undefined {
    for (const layer of fill) {
        if (layer && (layer as { type?: string }).type === "solid") return (layer as unknown as { color: Color }).color;
    }
    return undefined;
}

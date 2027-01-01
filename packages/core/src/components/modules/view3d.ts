import { lightingEntry } from "@/components/modules/lighting3d";
import { cameraOrbit, lerpColor3D, resolveColor3D } from "@/attributes/render3d/orbit";
import type { Color, NormalizedColor } from "@/attributes/shape/fill/color/parser";
import { Fills } from "@/attributes/shape/fill/chain";
import type { FillResolved } from "@/attributes/shape/fill/union";
import { gridGeometry3D, type Grid3DOptions } from "@/components/builtins/three/grid-geometry3d";
import type { BufferGeometry3D } from "@/render3d/geometry";
import { Graphics3D } from "@/render3d/graphics3d";
import { LENS_DEFAULTS, resolveCameraPlacement, type CameraData3D } from "@/render3d/camera";
import { isShadows3D, resolveShadows3D, type Clock3D, type Shadows3D } from "@/render3d/scene-settings";
import { lerpTone3D, toneOf, type ToneData3D } from "@/render3d/tone";
import { withStage } from "@/render3d/stage";
import { Scene3D } from "@/render3d/scene3d";
import type { Canvas3DFillResolved } from "@/attributes/shape/fill/implementations/canvas3d";
import { isSurfaceTexture3D, resolveSurfaceSource } from "@/render3d/texture";
import { forEachTexture3D } from "@/render3d/walk";
import type { Loader, RenderContext2D, Type, Values } from "@/components/factory/api";
import { focusDistance3D, focusEntry, fStopEntry, lensToFrame } from "@/components/modules/lens3d";
import { commandsFor } from "@/components/factory/commands-for";
import { Types } from "@/components/factory/types";
import { internalsOf } from "@/components/factory/views";
import * as Corners from "@/components/modules/corners";
import * as Paint from "@/components/modules/paint";
import { environmentData, environmentEntry, environmentTo, environmentToFrame } from "@/components/modules/environment3d";
import { fogData, fogEntry, fogTo, fogToFrame } from "@/components/modules/fog3d";
import { howLit, lightsEntry, lightStage, lightTo, lightToFrame } from "@/components/modules/lights3d";
import { indirectEntry, indirectOf, indirectTo, indirectToFrame } from "@/components/modules/indirect3d";
import { postData, postEntry, postTo, postToFrame } from "@/components/modules/post3d";

export { STAGE_ENVIRONMENT_DEFAULTS, STAGE_ENVIRONMENT_TYPES } from "@/components/modules/environment3d";
export { STAGE_FOG_DEFAULTS, STAGE_FOG_TYPES } from "@/components/modules/fog3d";
export { stageRig } from "@/components/modules/lights3d";
export { LIGHT_DEFAULTS as STAGE_LIGHT_DEFAULTS, LIGHT_TYPES as STAGE_LIGHT_TYPES } from "@/render3d/light";
export { STAGE_POST_DEFAULTS, STAGE_POST_TYPES } from "@/components/modules/post3d";
import { clockOf } from "@/components/modules/stage-kinds3d";

export { STAGE_REMOVED as removed } from "@/components/modules/stage-kinds3d";
import { optionalNumber, optionalVector3 } from "@/components/modules/three-entries";

/**
 * A viewport onto its 3D children, and everything scene-wide about them: the
 * camera and its lens, the lights, the air (fog) and what is all around
 * (environment), what the scene stands on, the floor grid and the render
 * settings. A child that sets a camera, lights, fog or an environment takes
 * over that part.
 *
 * With nothing set a scene is in a photo studio, on a ground that shows only its
 * shadow, seen through a 50 mm lens. Lengths are metres.
 */

function color3D(initial: Color): Type<Color, NormalizedColor> {
    return Types.custom<Color, NormalizedColor>(initial, { resolve: resolveColor3D, lerp: lerpColor3D });
}

export const state = {
    orbit: Types.number(35, { step: 1, unit: "°" }),
    elevation: Types.number(20, { min: -89, max: 89, step: 1, unit: "°" }),
    /** How far the camera is from what it looks at. */
    distance: Types.number(8, { min: 0.001, step: 0.1 }),
    /** The focal length, in millimetres on a sensor `sensor` wide, or how many degrees it sees from top to bottom, which wins. */
    lens: Types.number(LENS_DEFAULTS.lens, { min: 8, max: 800, step: 1, unit: "mm" }),
    sensor: Types.number(LENS_DEFAULTS.sensor, { min: 4, max: 70, step: 1, unit: "mm" }),
    fov: optionalNumber({ min: 1, max: 160, step: 1, unit: "°" }),
    /** What is out of focus blurs from `fStop` on: 1.4 a lot, 16 hardly. Unset, everything is sharp. */
    fStop: fStopEntry(),
    /** What is sharp: a distance, a point or a node's id; what the camera looks at while unset. */
    focus: focusEntry(),
    /** Perspective, or orthographic: parallel rays, `frustumHeight` units tall. */
    projection: Types.oneOf(["perspective", "orthographic"] as const),
    frustumHeight: Types.number(10, { min: 0.01, step: 0.1 }),
    /** The point the camera looks at and orbits; the origin while unset. */
    target: optionalVector3("origin"),
    lights: lightsEntry(),
    /** The air. */
    fog: fogEntry(),
    /** The surroundings that light the scene and may show behind it: a product studio while unset, dimmed to a fill beside lights of the stage's own. */
    environment: environmentEntry(),
    /** What the scene stands on, which shows only the shadows on it: at a height, or (`true`) at 0 or under what reaches lower. */
    ground: Types.custom<boolean | number>(true, { kind: "boolean", lerp: (from, to, t) => (typeof from === "number" && typeof to === "number" ? from + (to - from) * t : t < 1 ? from : to) }),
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
    /** On, off, or on at a `quality`. */
    shadows: Types.custom<Shadows3D>(true, { kind: "shadows3d", resolve: (value) => (value !== null && isShadows3D(value) ? value : value !== null) }),
    /** How surfaces answer light, unless one says its own: as the real thing while unset. */
    lighting: lightingEntry(),
    /** What stands near takes from the light all around, and what comes back off it. */
    indirect: indirectEntry(),
    /** How light brighter than a screen is brought onto one: `Tone.neutral()` while unset, `null` for light as it is. */
    tone: Types.custom<ToneData3D | null | undefined>(undefined, { kind: "tone3d", resolve: toneOf, lerp: lerpTone3D }),
    /** The steps its scene moves in, as stop motion is shot; every frame while `null`. */
    clock: Types.custom<Clock3D | null>(null, { kind: "clock3d", resolve: clockOf, lerp: (from, to, t) => (t < 1 ? from : to) }),
    /** In stops: +1 is twice as bright. */
    exposure: Types.number(0, { min: -10, max: 10, step: 0.25 }),
    post: postEntry(),
};

export const commands = commandsFor(state, {
    /** Move the default camera: only what is given moves. */
    orbitTo: { args: ["orbit", "elevation", "distance", "target", "frustumHeight"] },
    lookTo: { args: ["target"] },
    /** Zoom, or open and close the aperture. */
    lensTo: {
        args: { lens: optionalNumber({ min: 8, max: 800, step: 1, unit: "mm" }), fov: optionalNumber({ min: 1, max: 160, step: 1, unit: "°" }), fStop: fStopEntry() },
        run: (timeline, s) => {
            const { width, height } = timeline.node.size;
            const from = { lens: s.lens, sensor: s.sensor, fov: s.fov, fStop: s.fStop };
            const to = { ...timeline.args };
            return timeline.animate((t) => lensToFrame(from, to, height > 0 ? width / height : 1, t));
        },
    },
    /** Pull the focus to a distance, a point or a node. */
    focusTo: { args: ["focus"] },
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
    /** Move the indirect light's strength, reach and bounce: only those given. */
    indirectTo: {
        args: indirectTo.args,
        run: (timeline, s) => {
            const from = indirectOf(s.indirect, s.tone);
            const fields = { ...timeline.args };
            return timeline.animate((t) => ({ indirect: indirectToFrame(from, fields, t) }));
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

/**
 * What a view loads before a frame needs it: how it shades (shadows, the ground,
 * post passes, a lens blur), what its `environment` and `fog` read, and what `extend` draws.
 * Pass the `extend` your render hands {@link draw}.
 */
export function load(loader: Loader, extend?: (scene: Scene3D) => void, s: Partial<Pick<ViewState, "post" | "environment" | "fog" | "shadows" | "indirect" | "lighting" | "tone" | "ground" | "fStop">> = {}): void {
    const sky = environmentData(s.environment);
    const air = s.fog && fogData(s.fog, 1);
    const scene = new Scene3D();
    if (s.lighting) scene.lighting(s.lighting);
    standOn(scene, s);
    // Said to have none, too: a clip may draw the same things with them.
    if (!scene.shadowSettings()) scene.shadows(false);
    extend?.(scene);
    if (sky && scene.environmentDescriptor() === null) scene.environment(sky);
    if (air && scene.fogDescriptor() === null) scene.fog(air);
    if (s.fStop !== undefined && scene.cameraDescriptor() === null) scene.camera({ type: "perspective", fStop: s.fStop });
    const fill: Canvas3DFillResolved = { type: "canvas3D", scene };
    loader.fill(fill);
}

/** What a scene stands on and is shaded with, which its look says before a frame needs it. */
function standOn(scene: Scene3D, s: Partial<Pick<ViewState, "post" | "shadows" | "indirect" | "tone" | "ground">>): void {
    const post = postData(s.post);
    if (post.length > 0) scene.post(post);
    const shadows = resolveShadows3D(s.shadows ?? true);
    if (shadows) scene.shadows(shadows);
    scene.indirect(indirectOf(s.indirect, s.tone, scene.isEmpty() ? undefined : scene));
    scene.ground(s.ground ?? true);
}

const lookedAt = (camera: CameraData3D | null) => (camera ? resolveCameraPlacement(camera).lookAt : undefined);

/** How far off what `camera` looks at is. */
function looksAt(camera: CameraData3D | null): number | undefined {
    if (!camera) return undefined;
    const { position, lookAt } = resolveCameraPlacement(camera);
    return lookAt && Math.hypot(position.x - lookAt.x, position.y - lookAt.y, position.z - lookAt.z);
}

const grids = new WeakMap<object, { readonly key: string; readonly geometry: BufferGeometry3D }>();

/**
 * Your 3D children's scene with this view's settings, its grid, and the default
 * camera and lights where the scene has none; `extend` draws more into it last.
 * `null` when there is nothing to show.
 */
export function scene(ctx: RenderContext2D, s: ViewState, extend?: (scene: Scene3D) => void): Scene3D | null {
    const now = withStage(ctx.size.height, () => build(ctx, s, extend));
    const held = s.clock && heldScene(ctx, s.clock.fps);
    if (!held) return now;
    if (!s.clock?.camera && now) {
        const own = stageCameras.get(now) !== now.cameraDescriptor();
        held._seenAs(own ? now : null);
        // Its focus is on what is shown.
        if (!own) stageCamera(held, s);
    }
    return internalsOf(ctx).showing(held);
}

/** The scene at the last of `fps` steps a second, where that is another than now's. */
function heldScene(ctx: RenderContext2D, fps: number): Scene3D | null {
    const { host } = internalsOf(ctx);
    return host._simPast()?.held(host, fps) ?? null;
}

function build(ctx: RenderContext2D, s: ViewState, extend?: (scene: Scene3D) => void): Scene3D | null {
    const scene = ctx.scene3D();
    const hasChildren = scene.ops().length > 0;
    if (s.lighting && scene.lightingDescriptor() === null) scene.lighting(s.lighting);
    standOn(scene, s);
    if (s.tone !== undefined || s.exposure !== 0) scene.tone({ mapping: s.tone, exposure: s.exposure });
    if (!scene.ops().some((op) => op.kind === "light")) lightStage(scene, s.lights);
    const own = scene.environmentDescriptor();
    const lit = howLit(scene, lookedAt(scene.cameraDescriptor()) ?? s.target ?? { x: 0, y: 0, z: 0 });
    if (own === null) scene.environment(environmentData(s.environment, lit) ?? null);
    else if (own.shadow === undefined && lit.cast > 0) scene.environment({ ...own, shadow: 1 - lit.cast });
    if (scene.fogDescriptor() === null) scene.fog(fogData(s.fog, looksAt(scene.cameraDescriptor()) ?? s.distance) ?? null);
    const fog = scene.fogDescriptor();
    if (fog && fog.type !== "volume" && fog.color === undefined) {
        const base = firstSolid(s.fill);
        if (base !== undefined) scene.fog({ ...fog, color: base });
    }
    if (s.showGrid) {
        scene.draw(new Graphics3D().line({
            geometry: gridOf(internalsOf(ctx).host, s),
            segments: true,
            material: { type: "lineBasic", toneMapped: false },
        }));
    }
    if (!extend && scene.isEmpty() && !hasChildren) return null;
    if (scene.cameraDescriptor() === null) stageCamera(scene, s);
    extend?.(scene);
    scene._settle(internalsOf(ctx).host._meshes3D());
    return scene.isEmpty() ? null : scene;
}

const stageCameras = new WeakMap<Scene3D, CameraData3D | null>();

/** The camera of a scene that has none of its own. */
function stageCamera(scene: Scene3D, s: ViewState): void {
    const place = { orbit: cameraOrbit(s.orbit), elevation: s.elevation, distance: s.distance, ...(s.target ? { target: s.target } : {}) };
    if (s.projection === "orthographic") scene.orthographic({ ...place, frustumHeight: s.frustumHeight });
    else {
        const camera = { ...place, type: "perspective" as const, sensor: s.sensor, ...(s.fov === undefined || s.fov === null ? { lens: s.lens } : { fov: s.fov }) };
        scene.camera(s.fStop === undefined ? camera : { ...camera, fStop: s.fStop, focus: focusDistance3D(scene, camera, s.focus) });
    }
    stageCameras.set(scene, scene.cameraDescriptor());
}

/** The box painted, with the scene as its top fill layer. */
export function draw(ctx: RenderContext2D, s: ViewState & Parameters<typeof Paint.draw>[1] & Values<typeof Corners.state>, extend?: (scene: Scene3D) => void): void {
    const built = scene(ctx, s, extend);
    const internals = internalsOf(ctx);
    if (built && !internals.probing) {
        built.assertBalanced();
        built.under = topFill(s.fill);
        // A surface texture draws a detached 2D node: it renders in this node's scope.
        const host = (built._host() ?? internals.host) as unknown as { attachDetached(node: object): void };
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

import type { LightingData3D } from "@/render3d/lighting";
import type { NodeOf } from "@/components/factory/api";
import { component2d } from "@/components/factory/component2d";
import * as Corners from "@/components/modules/corners";
import * as Flow from "@/components/modules/flow";
import * as Paint from "@/components/modules/paint";
import * as View3D from "@/components/modules/view3d";
import type { Indirect3D, PostEffect3D, Shadows3D } from "@/render3d/scene-settings";
import type { ToneData3D } from "@/render3d/tone";
import type { RectProps } from "@/components/builtins/geometry/geometry";
import type { Color } from "@/attributes/shape/fill/color/parser";
import type { StageEnvironment3D } from "@/components/modules/environment3d";
import type { StageFog3D } from "@/components/modules/fog3d";
import type { StageFocus3D } from "@/components/modules/lens3d";
import type { StageLight3D } from "@/components/modules/lights3d";
import type { Vector3Input } from "@/render3d/vector3";

/**
 * The 3D viewport: a rect whose top fill layer is its 3D children's scene, seen
 * by their camera (or the default one), with its 2D children drawn over it.
 */
export const Canvas3D = component2d({
    key: "canvas3d",
    state: { ...Paint.state, ...Flow.state, ...Corners.state, ...View3D.state },
    defaults: { width: "fill", height: "fill" },
    commands: { ...Paint.commands, ...Flow.commands, ...View3D.commands },
    removed: View3D.removed,
    allowedChildren: ["2d", "3d"],
    load: (loader, state) => View3D.load(loader, undefined, state),
    measure: (measurer, state, children) => Flow.measure(measurer, state, children, Paint.inset(state)),
    layout: (box, state, children) => Flow.layout(box, state, children, Paint.inset(state)),
    render: (ctx, state) => View3D.draw(ctx, state),
});

export type Canvas3D = NodeOf<typeof Canvas3D>;

// What code building a 3D viewport names its props as.

export interface Canvas3DProps extends RectProps {
    /** Ceiling on the 3D buffer's device-pixel ratio, default 2; lower it for an expensive scene (renders smaller, scaled up on composite). */
    maxPixelRatio: number;
    /** Multisample the 3D pass. Default true. */
    antialias: boolean;
    /** Soft shadows from every light that casts them, on by default at medium quality: `{ quality: "high" }`, or `false` for none. */
    shadows: Shadows3D;
    /** What stands near takes from the light all around, so that corners and creases darken, and what comes back off it in its own colour: a switch, or its `strength`, `reach` in metres and `bounce`. On by default, but off with `tone: null` and where nothing is drawn in real light. */
    indirect: Indirect3D;
    /** How surfaces answer light where a material says no `lighting` of its own: `Lighting.toon({ ramp })`, `Lighting.unlit()`, `Lighting.shader(SOURCE)`. As the real thing while unset. */
    lighting: LightingData3D;
    /** How light brighter than a screen is brought onto one. Default `Tone.neutral()`; `null` shows colours as they are written and lit. */
    tone: ToneData3D | null;
    /** In stops: +1 is twice as bright, −1 half. Default 0. */
    exposure: number;
    /** Passes over the 3D frame in linear HDR, before tone mapping: `Post.bloom`, `Post.shader`, `Post.ssr` (reflections, shaded with the surfaces), and `Post.outline` over the finished picture. Short by design: the 2D `effects` chain already runs over the composited result. */
    post: PostEffect3D | readonly PostEffect3D[];
    /** Motion blur of everything in the scene, the camera's moves included, on an export that samples each frame (`sampling.samples` > 1): degrees the shutter stays open per frame, centred on it. 180 is a film camera's; 0 (the default) is none. */
    shutter: number;
    /** The camera as three numbers rather than a camera a child sets, so a timeline `to` can tween it, a scrub reproduce it, and a drag-to-orbit write the values the timeline reads. Only read when the scene has no camera of its own. */

  /** Camera orbit about the vertical axis, in **degrees**. Animate this to spin. */
  orbit: number;
  /** Camera elevation above the ground plane, in **degrees**. */
  elevation: number;
  /** How far the camera is from what it looks at, in metres. Default 8. */
  distance: number;
  /** The lens's focal length, in millimetres: 24 is wide, 50 (the default) as an eye sees, 85 for a face, 135 flat and close. */
  lens: number;
  /** The width of the sensor behind the lens, in millimetres. Default 36, a full frame camera's. */
  sensor: number;
  /** Vertical field of view in **degrees**, instead of a {@link lens}: set one of them. */
  fov: number;
  /** The aperture: 1.4 blurs all but what is in focus, 16 hardly anything. Unset, everything is sharp. */
  fStop: number;
  /** What is sharp: a distance in metres, a point, or the id of a node on the stage. Default what the camera looks at. */
  focus: StageFocus3D;
  /** Perspective (default), or orthographic: parallel rays, {@link frustumHeight} metres tall. */
  projection: "perspective" | "orthographic";
  /** Orthographic only: the visible height, in metres. */
  frustumHeight: number;
  /** The point the camera looks at and orbits. Default the origin. */
  target: Vector3Input;
  /** The lights, as a list of differently shaped items (ambient, sun, sky, lamp, spot, soft box). Default none, since the {@link environment} lights the scene. A child that adds a light (`ctx.light`) replaces them all. */
  lights: StageLight3D[];
  /** The air: `Fog.distance`, `Fog.thick`, or `Fog.volume` written in WGSL. Default `null`, clear. */
  fog: StageFog3D | null;
  /** The surroundings that light the scene and may show behind it: a photo studio, a panorama, a sky written in WGSL (`Env`), or `null` for nothing. Default the product studio, dimmed to a third where the scene has lights of its own. */
  environment: StageEnvironment3D | null;
  /** What the scene stands on: invisible but for the shadows on it. `true` (the default) is at height 0, or under what reaches lower; a number is its height; `false` is none. */
  ground: boolean | number;

  /** Whether a grid is drawn on the ground. **Off by default**: it is an authoring reference, not part of the picture. */
  showGrid: boolean;
  /** Total extent of the grid, in metres. */
  gridSize: number;
  /** How many cells across it. */
  gridDivisions: number;
  /** Every Nth line is drawn heavier. */
  gridMajorEvery: number;
  gridColor: Color;
  gridMajorColor: Color;
  /** Whether the two coloured axis lines are drawn. Off by default, as above. */
  showAxes: boolean;
  axisXColor: Color;
  axisZColor: Color;
  /** How much of the way to the edge the grid has faded out, in `[0, 1]`. */
  gridFade: number;
  /** What the grid fades into when the node's own fills don't answer. **Derived, not authored**: the horizon dissolves into the first solid layer of `fill` (the background), falling back to this only when the stack has none; a different colour would ring the horizon with a halo, so there is nothing to keep in step (see {@link Canvas3DView.fadeColor}). Same rule as fog with no colour (`View3D.scene`). */
  gridFadeColor: Color;
}

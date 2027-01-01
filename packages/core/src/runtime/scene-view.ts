import { cameraOrbit, lerpColor3D, resolveColor3D } from "@/attributes/render3d/orbit";
import type { Color } from "@/attributes/shape/fill/color/parser";
import { linearRgb } from "@/components/builtins/three/grid-geometry3d";
import { fieldOfView3D, type CameraData3D } from "@/render3d/camera";
import type { BufferGeometry3D } from "@/render3d/geometry";
import { Graphics3D } from "@/render3d/graphics3d";
import type { Look3D } from "@/render3d/looks";
import type { Scene3D } from "@/render3d/scene3d";
import type { Vector3Input } from "@/render3d/vector3";

interface Box { x: number; y: number; width: number; height: number }

/**
 * Looking round a `Canvas3D`'s scene without moving its camera: the host's own view of it, over the whole surface,
 * with the frame small in {@link inset}. Held by the session and never by the document, so nothing that is exported
 * or captured shows it.
 */
export interface SceneView {
    /** The viewport's document id. A frame whose track has no such node is drawn as usual. */
    nodeId: string;
    /** Degrees, as the `Canvas3D` props of the same names. */
    orbit: number;
    elevation: number;
    /** Distance from {@link target}. */
    distance: number;
    target?: Vector3Input;
    /** Of an orthographic camera: the visible height, else the scene camera's own. */
    frustumHeight?: number;
    /**
     * Where the viewport's box stands, in viewport space (centre, y-up): a view equal to the scene's camera shows here
     * what the box shows. The scene goes on past it. Everything read off the viewport's 3D children answers for it.
     */
    rect: Box;
    /** Where the frame is drawn, in the surface's own px: its centre from the surface's, y down. `null` leaves it out. */
    inset: Box | null;
    /** Behind the scene where the viewport has no solid fill of its own. */
    background: Color;
    /** Whether the floor grid is drawn; it is unless this is `false`. */
    grid?: boolean;
}

/** What a backend needs to draw a {@link SceneView}. */
export interface SceneViewDraw {
    /** The viewport's id. */
    nodeId: string;
    rect: Box;
    inset: Box | null;
    background: Color;
    /** The scene as the view sees it, `extent` box heights tall; asked for once the frame has been drawn. */
    scene(extent: number): Scene3D | null;
}

/** The view's place with the lens of the scene's own camera, whose clip planes were chosen for where it stands. */
export function sceneViewCamera(view: SceneView, lens: CameraData3D | null, extent = 1): CameraData3D {
    const place = { orbit: cameraOrbit(view.orbit), elevation: view.elevation, distance: view.distance, target: view.target ?? 0 };
    // A symmetric view scaled up is the same projection with more round the edges.
    if (lens?.type === "orthographic") {
        return { type: "orthographic", ...place, frustumHeight: (view.frustumHeight ?? lens.frustumHeight ?? 10) * extent };
    }
    const { width, height } = view.rect;
    const half = (fieldOfView3D(lens ?? {}, height > 0 ? width / height : 1) * Math.PI) / 360;
    return { type: "perspective", ...place, fov: (Math.atan(Math.tan(half) * extent) * 360) / Math.PI };
}

let grid: { key: string; geometry: BufferGeometry3D } | null = null;

const FLOOR = { type: "lineBasic", toneMapped: false } as const;
/** What a view draws that no frame does. */
export const SCENE_VIEW_LOOK: Look3D = { kind: "line", material: FLOOR };

const CELLS = 60;
const MAJOR = 10;
const AXIS_X = "#c8404f";
const AXIS_Z = "#2f6fd0";

/** The floor, in cells a power of ten that suits how far off the view is. */
export function sceneViewGrid(view: SceneView, background: Color): Graphics3D {
    const cell = 10 ** Math.round(Math.log10(Math.max(view.distance, 1e-6) / 12));
    const key = `${cell}:${JSON.stringify(background)}`;
    if (grid?.key !== key) grid = { key, geometry: gridOf(cell, background) };
    return new Graphics3D().line({ geometry: grid.geometry, segments: true, material: FLOOR });
}

function gridOf(cell: number, background: Color): BufferGeometry3D {
    const position: number[] = [];
    const color: number[] = [];
    const point = (x: number, z: number, tint: Color) => {
        position.push(x * cell, 0, z * cell);
        color.push(...linearRgb(lerpColor3D(resolveColor3D(tint), resolveColor3D(background), Math.min(1, Math.hypot(x, z) / CELLS))));
    };
    const faint = (axis: string) => lerpColor3D(resolveColor3D(background), resolveColor3D(axis), 0.45);
    const axisX = faint(AXIS_X), axisZ = faint(AXIS_Z);
    const minor = toward(background, 0.05), major = toward(background, 0.11);
    for (let i = -CELLS; i <= CELLS; i++) {
        const line = i % MAJOR === 0 ? major : minor;
        // In pieces: the fade runs between a piece's ends, and a whole line's are both at the rim.
        for (let at = -CELLS; at < CELLS; at += MAJOR) {
            for (const end of [at, at + MAJOR]) point(end, i, i === 0 ? axisX : line);
            for (const end of [at, at + MAJOR]) point(i, end, i === 0 ? axisZ : line);
        }
    }
    return { type: "buffer", position: new Float32Array(position), color: new Float32Array(color) };
}

/** `color` mixed by `amount` toward white, or toward black where it is light. */
function toward(color: Color, amount: number): Color {
    const [r, g, b] = resolveColor3D(color) as readonly number[];
    const end = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5 ? 0 : 1;
    const mix = (c: number) => c + (end - c) * amount;
    return [mix(r), mix(g), mix(b), 1] as Color;
}

/** The viewport's own background: its first solid fill layer. */
export function solidFillOf(fill: unknown): Color | null {
    if (!Array.isArray(fill)) return null;
    for (const layer of fill as readonly ({ type?: string; color?: Color } | null)[]) {
        const color = layer?.type === "solid" ? layer.color : undefined;
        if (color !== undefined && ((resolveColor3D(color) as readonly number[])[3] ?? 1) > 0) return color;
    }
    return null;
}

import type { LightingData3D } from "./lighting";
import type { Color } from "@/attributes/shape/fill/color/parser";
import type { Vector2 } from "@/attributes/layout/vector2";
import type { Vector3 } from "./vector3";
import type { Fill3D } from "./fill3d";
import type { Blend3D, Faces3D } from "./transform";
import type { ShaderSource3D } from "./shader";
import type { Texture3D, TextureProjection3D } from "./texture";
import type { MaterialLayer3D } from "./material-layers";

/** State every material shares. **Structural** fields change the compiled shader: they switch rather than tween. */
export interface MaterialCommon3D {
    /** 0–1. Free to animate; blending is turned on for you below 1. */
    opacity?: number;
    /** Hide without removing. Free to animate. */
    visible?: boolean;

    /**
     * **Structural, and normally derived.** The renderer turns blending on whenever the material needs it (`opacity`
     * below 1, a colour with alpha, an opacity picture, glass), so a fade needs no second flag. Set it only to *force*
     * blending on an opaque material (draw order); `false` doesn't turn off blending a lower alpha requires.
     */
    transparent?: boolean;
    /** **Structural.** Discard fragments below this alpha. Cheap cutout transparency. */
    alphaTest?: number;
    /** **Structural.** Which faces to rasterize. Default `"front"`. */
    faces?: Faces3D;
    /** **Structural.** Draw edges only. */
    wireframe?: boolean;
    /** **Structural.** How the colour combines with the framebuffer. */
    blend?: Blend3D;
    /** **Structural.** Bring its light onto the screen with the scene's, by its tone mapping and exposure. Default true for what is lit; `Lighting.unlit()`, lines, points and sprites take no light, and are the very colour they say. */
    toneMapped?: boolean;

    /** Write to the depth buffer. **Derived unless stated**: a blended surface doesn't write depth and an opaque one does (three defaults `true`, so a translucent mesh would occlude what's drawn after it). Set it for a translucent surface that should occlude. */
    depthWrite?: boolean;
    /** Test against the depth buffer. Turn off to force draw-on-top. */
    depthTest?: boolean;
    /** Nudge depth to break z-fighting between coplanar surfaces. The two values are drawn in steps, within an eighth of what is asked. */
    polygonOffset?: boolean;
    polygonOffsetFactor?: number;
    polygonOffsetUnits?: number;
}

/** A clear layer on top: lacquer, car paint, varnish, a wet surface. */
export interface Coat3D {
    /** 0–1, how much of the surface it covers. Default 1. */
    amount?: number;
    /** 0 a mirror finish → 1 matt. Default 0. */
    roughness?: number;
}

/** Fibres that catch the light at grazing angles: velvet, felt, brushed cotton, dust. */
export interface Sheen3D {
    /** 0–1. Default 1. */
    amount?: number;
    /** Default white. */
    color?: Color;
    /** 0 a tight rim → 1 a soft haze. Default 1. */
    roughness?: number;
}

/** Light goes in, spreads and comes out elsewhere: marble, wax, skin, milk, jade, leaves. The edge of the shade turns soft, and thin parts glow with the light behind them. */
export interface Subsurface3D {
    /** 0–1, how much of the light the surface doesn't mirror goes in. Default 1. */
    amount?: number;
    /** What the light that comes through is tinted, over the surface's own colour. Of its red, green and blue, the strongest goes as far as `radius` and the others less, so red is skin. Default white. */
    color?: Color;
    /** How far light gets inside, in metres: what is thinner glows, what is much thicker only looks softer. Default 0.02. */
    radius?: number;
}

/**
 * Light passes through: window glass, a bottle, water, clear plastic. Bent by {@link LitMaterial3D.ior}, blurred by `roughness`.
 *
 * It shows the picture behind it, shifted. Where the scene's `ssr` has `rays`, light is followed through the mesh instead: into it, off
 * the inside, and out to what is really there. That takes a closed mesh and a {@link thickness}, which then only says that it bends.
 */
export interface Glass3D {
    /** 0–1, how much of the light that isn't reflected goes through. Default 1. */
    amount?: number;
    /** How much material the light crosses, in the mesh's units: the wall of a bottle, the whole of a marble. Default `0`, a thin pane that doesn't bend it. */
    thickness?: number;
    /** What white light has become after {@link tintDepth} of the material. Default clear. */
    tint?: Color;
    /** How deep light goes before it has the {@link tint}. Default, and at `0`: one {@link thickness}, or the whole of a thin pane. */
    tintDepth?: number;
}

/** Fine parallel scratches that stretch a highlight across them: brushed steel, a turned knob, hair, satin. */
export interface Brushed3D {
    /** 0–1. Default 1. */
    amount?: number;
    /** Degrees, from the texture's u direction toward v: which way the scratches run. */
    angle?: number;
    /** Direction per pixel: red and green the direction (0.5 is none), blue the strength. */
    map?: Texture3D;
}

/** A film thin enough to split light into colours: a soap bubble, oil on water, heated steel, a beetle's shell. */
export interface Film3D {
    /** 0–1. Default 1. */
    amount?: number;
    /** Nanometres: some 100 to 1000. A pair is the film where {@link map} is black and white. Default 400. */
    thickness?: number | readonly [number, number];
    /** The film's index of refraction. Default 1.3. */
    ior?: number;
    /** Where between its two thicknesses the film is, in the green channel. */
    map?: Texture3D;
}

/** The scene reflected in a flat surface: a polished floor, a table top. Blurred by `roughness`, strongest at grazing angles. The surface must be flat (a plane, a disc, a thin box), and one plane a scene: it draws the scene a second time, mirrored. */
export interface Mirror3D {
    /** 0–1. Default 1. */
    amount?: number;
    /** How high above the plane a reflection has faded out, in metres. 0, the default, never fades. */
    fade?: number;
}

/** How far the pictures in {@link MaterialMaps3D} that shape the surface reach. */
export interface Relief3D {
    /** How strongly {@link MaterialMaps3D.normal} tilts the surface: 0 smooth, 1 as scanned. Default 1. */
    normal?: number;
    /** How strongly {@link MaterialMaps3D.occlusion} darkens the crevices, 0–1. Default 1. */
    occlusion?: number;
    /** How much higher {@link MaterialMaps3D.height}'s white stands than its black, in the mesh's units. Default 0, where it does nothing. */
    height?: number;
    /** The brightness of the height picture that stays where the mesh is, 0–1. Default 0.5. */
    level?: number;
    /**
     * What stands out by `height`. `"vertices"`, the default, moves the mesh's own, so it needs many, and its outline and its shadow
     * show it. `"pixels"` leaves the mesh flat and finds what each pixel would see of the heights: one face is enough, and only its
     * outline stays straight. For bricks, cobbles and bark.
     */
    by?: "vertices" | "pixels";
}

/**
 * The pictures a surface is made of, and how they lie on it. A scanned material is one of these, shared between
 * meshes: its pictures, and the `size` in metres that one tile covers. A picture in `fill` is placed by
 * {@link MaterialOptions3D.fillSpan}, not by these.
 *
 *   const oak = { color: "oak/color.jpg", normal: "oak/normal.jpg", orm: "oak/orm.jpg", size: 1.2 };
 *   Box3D({ material: { maps: oak } })
 *
 * One placement moves them all. They repeat, unless one says `wrapS`/`wrapT`.
 */
export interface MaterialMaps3D {
    /** The surface's own colour, multiplied by `fill`. */
    color?: Texture3D;
    /** The direction the surface faces, in tangent space with green up (OpenGL). */
    normal?: Texture3D;
    /** Occlusion, roughness and metalness in one picture's red, green and blue, as glTF packs them. */
    orm?: Texture3D;
    /** Light that reaches into crevices, in red. In place of `orm`'s, as are the next two. */
    occlusion?: Texture3D;
    /** Multiplied by `roughness`, which is 1 unless you say so; read from green. */
    roughness?: Texture3D;
    /** Multiplied by `metalness`, which is 1 unless you say so where there is one; read from blue. */
    metalness?: Texture3D;
    /** What shows, in green: black is a hole. */
    opacity?: Texture3D;
    /** Multiplied by `emission`. */
    emission?: Texture3D;
    /** Used by {@link Relief3D.height}, in red. */
    height?: Texture3D;

    /** What one tile covers in the mesh's own units, which are metres: a number, or its width and height. It comes out right whatever the mesh's UVs are; a model file's own node scales count, the scene's don't. On a shape that closes on itself a whole number of tiles goes around, so animating it jumps by a tile: use `projection: "object"` there. */
    size?: number | readonly [number, number];
    /** Without a {@link size}: tiles across the mesh's UVs, from 0 to 1. */
    repeat?: number | readonly [number, number];
    /** In tiles. */
    offset?: readonly [number, number];
    /** Degrees. */
    rotation?: number;
    /** Where the pictures are pinned. `"object"` and `"world"` project them from three sides, for a shape without good UVs, and need a {@link size}. Default `"uv"`. */
    projection?: TextureProjection3D;
    /** How sharply the three sides hand over: higher is a narrower seam. Default 4. */
    sharpness?: number;
    /** **Structural.** Hides that the pictures repeat, on a surface many tiles wide: each patch of it shows them from another place, and patches run into each other. Reads every picture twice. Default false. */
    breakup?: boolean;
    /** What {@link breakup} moves patches by, for pictures of something regular: how many times its pattern fits into a tile, across and up, so that joints meet. A tile of 5 bricks by 14 rows, every other one shifted, is `[5, 7]`. Unset: by any distance. */
    breakupGrid?: number | readonly [number, number];
}

/** What one picture in a `fill` is laid over: {@link MaterialOptions3D.fillSpan}. */
export type FillSpan3D = "object" | "side";

/** What a lit material has beside the six values a mesh takes itself: a group to each idea. A group that is there is on. */
export interface MaterialOptions3D extends MaterialCommon3D {
    /**
     * What one picture in `fill` spans: the whole `"object"`, its 2D box laid over the mesh's `x` and `y` as seen from the
     * front (top to bottom is one run over every side, and the parts share it), or each `"side"`, once, by the mesh's uvs.
     * Unset, a gradient spans the object and any other picture each side. `maps` places neither. A colour and a noise are
     * not pictures.
     */
    fillSpan?: FillSpan3D;
    maps?: MaterialMaps3D;
    relief?: Relief3D;
    coat?: Coat3D;
    sheen?: Sheen3D;
    subsurface?: Subsurface3D;
    glass?: Glass3D;
    brushed?: Brushed3D;
    film?: Film3D;
    mirror?: Mirror3D;
    /** Materials that lie over this one, **topmost first**, at most 64 (`MAX_MATERIAL_LAYERS`): rust on its edges over mud toward the bottom. They are blended point by point, then lit once. */
    layers?: readonly MaterialLayer3D[];
    /** 0–1, how solid this material is: below 1 it is seen through where no layer lies on it, and what lies on it stays. `opacity` fades both. Default 1. */
    strength?: number;
    /** Index of refraction: how much the surface reflects head on, and how glass bends light. 1.33 water, 1.5 glass, plastic and most of what isn't metal, 2.42 diamond. Default 1.5. */
    ior?: number;
    /** Multiplies the light it takes from the environment. Default 1. */
    environment?: number;
    /** How it answers light, in place of the scene's: `Lighting.toon({ ramp })`, `Lighting.unlit()`, `Lighting.shader(SOURCE)`. Unset is the scene's, which is realistic unless it says. */
    lighting?: LightingData3D;
    /** **Structural.** One normal a triangle: facets. */
    flat?: boolean;
}

/** The six values a mesh takes itself. */
export interface MaterialBasics3D {
    /** What the surface is made of: a colour, a picture, a gradient, 2D content. Default white. */
    fill?: Fill3D;
    /** 0 mirror-smooth → 1 fully diffuse. Default 1. */
    roughness?: number;
    /** 0 anything else → 1 bare metal, which tints its reflections by `fill`. Default 0. */
    metalness?: number;
    opacity?: number;
    /** Light of its own. Bloom in the post chain is what makes it glow; it doesn't light other things. */
    emission?: Color;
    /** Default 1. */
    emissionStrength?: number;
}

/** Everything a surface can be: metal, plastic, wood, cloth, glass, lacquer, and drawn ones. The one material there is, beside lines, points, sprites, shadows, debug views and WGSL. */
export interface LitMaterial3D extends MaterialBasics3D, MaterialOptions3D {
    type?: "lit";
}

/**
 * What a {@link MaterialLayer3D} is made of: everything of a surface that can differ from one point to the next. A mesh
 * has one shape, one plane it mirrors and one lighting, so `relief.height`, `mirror`, `lighting` and the like
 * are the mesh's own.
 */
export type LayerMaterial3D = Pick<LitMaterial3D,
    | "fill" | "fillSpan" | "roughness" | "metalness" | "ior" | "emission" | "emissionStrength"
    | "maps" | "relief" | "coat" | "sheen" | "subsurface" | "glass" | "brushed" | "film">;

/** Surface normals as RGB. A debugging workhorse. */
export interface NormalMaterial3D extends MaterialCommon3D {
    type: "normal";
    /** **Structural.** One normal a triangle: facets. */
    flat?: boolean;
}

/** Depth as greyscale. For debugging and custom depth passes. */
export interface DepthMaterial3D extends MaterialCommon3D {
    type: "depth";
}

/** Shading for a `points` cloud. */
export interface PointsMaterial3D extends MaterialCommon3D {
    type: "points";
    color?: Color;
    /** How wide a dot is, in pixels where `sizeAttenuation` is off or the camera is orthographic. */
    size?: number;
    /** Shrink distant points with perspective. Default true. */
    sizeAttenuation?: boolean;
    map?: Texture3D;
}

/** The colour of a `line`. Its `stroke` says how thick it is; `width`, in pixels, counts where that doesn't. */
export interface LineBasicMaterial3D extends MaterialCommon3D {
    type: "lineBasic";
    color?: Color;
    width?: number;
}

/** A dashed line, where its `stroke` has no `dash` of its own. */
export interface LineDashedMaterial3D extends MaterialCommon3D {
    type: "lineDashed";
    color?: Color;
    width?: number;
    dashSize?: number;
    gapSize?: number;
    /** How many of the dashes and gaps lie in the length of one. */
    scale?: number;
}

/** Shading for a camera-facing `sprite`. */
export interface SpriteMaterial3D extends MaterialCommon3D {
    type: "sprite";
    color?: Color;
    map?: Texture3D;
    /** Degrees. */
    rotation?: number;
}

/** Receives shadows onto an otherwise invisible surface. For AR-style grounding. */
export interface ShadowMaterial3D extends MaterialCommon3D {
    type: "shadow";
    color?: Color;
}

/** A shader uniform value. Narrow on purpose: plain, inspectable, interpolable data keeps a shader-driven scene seekable. */
export type Uniform3D =
    | number
    | boolean
    | Color
    | Vector2
    | Vector3
    | { x: number; y: number; z: number; w: number }
    | readonly number[]
    | Texture3D;

/** What an author's `fn surface` takes over and into it, as a lit material does; `fn shade`, a final colour, takes none of it. Glass is tinted by the colour `fn surface` returns. */
export type SurfaceOver3D = "coat" | "sheen" | "subsurface" | "glass" | "brushed" | "film" | "layers" | "strength" | "ior" | "environment";

/**
 * A surface written in WGSL. The entry functions decide what it is: `fn surface(in: SurfaceIn) -> Surface` a lit one,
 * `fn shade(in: SurfaceIn) -> vec4f` its final linear HDR colour, and beside either, or alone, `fn vertex(in: VertexIn)
 * -> Vertex` a displacement that shadows follow.
 */
export interface SurfaceMaterial3D extends MaterialCommon3D, ShaderSource3D, Pick<MaterialOptions3D, SurfaceOver3D> {
    type: "surface";
    /** As a lit material's, the scene mirrored in this mesh's own plane; `true` only draws that, for the shader to read as `reflection(uv)`. One plane per scene. */
    mirror?: boolean | Mirror3D;
    /** How far `vertex` may move a point, in the mesh's own units: grows its bounds, so a displaced point is never culled. */
    reach?: number;
    /** What it does with light, in place of the scene's. For `fn surface`, which takes a `Lighting.shader(SOURCE)` or real light. */
    lighting?: LightingData3D;
    /** Drawn instead when the source does not compile; without it nothing is. */
    fallback?: Material3D;
}

/** What fills a `volume`, written in WGSL as `fn medium(in: VolumeIn) -> Medium`; the engine marches, lights and shadows it. */
export interface VolumeMaterial3D extends ShaderSource3D {
    type: "volume";
    /** Samples along each ray. Default 64. */
    steps?: number;
}

/** Every material a drawable can be shaded with. Without a `type` it is a lit one. */
export type Material3D =
    | LitMaterial3D
    | NormalMaterial3D
    | DepthMaterial3D
    | PointsMaterial3D
    | LineBasicMaterial3D
    | LineDashedMaterial3D
    | SpriteMaterial3D
    | ShadowMaterial3D
    | SurfaceMaterial3D;

/** @internal A look that stands in place of a mesh's own material, so without the colours the mesh itself has. */
export const isPlain3D = (material: object): boolean => (material as { _plain?: true })._plain === true;

/** @internal Marks a look as one {@link isPlain3D} answers for. */
export const plain3D = (material: object): Material3D => ({ ...material, _plain: true }) as unknown as Material3D;

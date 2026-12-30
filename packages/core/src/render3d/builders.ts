import { MOVED_SHAPES, NO_PASS } from "./leftovers3d";
import { grassGeometry3D, type GrassOptions3D } from "./scatter";
import { studioData3D, type StudioOptions3D } from "./studio";
import type {
    BufferGeometry3D, EdgesGeometry3D, Geometry3D, GpuGeometry3D, ModelGeometry3D, ParametricGeometry3D, WireframeGeometry3D,
} from "./geometry";
import type { Color } from "@/attributes/shape/fill/color/parser";
import { shaderTexture3D, type GpuTextureRef3D } from "./gpu";
import type {
    DepthMaterial3D, LineBasicMaterial3D, LineDashedMaterial3D, LitMaterial3D, MaterialCommon3D, NormalMaterial3D,
    PointsMaterial3D, ShadowMaterial3D, SpriteMaterial3D, SurfaceMaterial3D, VolumeMaterial3D,
} from "./material";
import { materialKindIssue3D } from "./material-lit";
import { MOVED_KINDS } from "./material-table";
import type { EnvironmentData3D, FogData3D, PostEffect3D } from "./scene-settings";
import { shaderSource3D, type ShaderOptions3D } from "./shader";
import type { DataTexture3D, ImageTexture3D, SurfaceSource3D, SurfaceTexture3D, TextureOptions3D } from "./texture";
import { wrapped3D } from "./wrapped";

/** A descriptor's own params, with the `type` discriminant removed. */
type ParamsOf<T> = Omit<T, "type">;

/** Geometry that is given and not made: raw vertices, a loaded model's, a GPU program's, and the lines over any other. For shapes and whatever is built of them, see {@link Solid}. */
export const Geo = {
    /** Raw vertex buffers — any mesh you can compute. */
    buffer: (o: ParamsOf<BufferGeometry3D>): BufferGeometry3D => ({ type: "buffer", ...o }),
    /** A surface sampled over a `[0,1]²` grid. Sugar over {@link Geo.buffer}. */
    parametric: (o: ParamsOf<ParametricGeometry3D>): ParametricGeometry3D => {
        if ("revision" in o && o.revision !== undefined) throw new TypeError("Geo.parametric has no \"revision\" any more: write `changes: [ … ]` with every value that `vertex` and `color` read and that can change.");
        return { type: "parametric", ...o };
    },

    /** The hard edges of another geometry — a clean outline, no triangulation diagonals. */
    edges: (source: Geometry3D, o?: Omit<ParamsOf<EdgesGeometry3D>, "source">): EdgesGeometry3D =>
        ({ type: "edges", source, ...o }),
    /** Every triangle edge of another geometry. */
    wireframe: (source: Geometry3D): WireframeGeometry3D => ({ type: "wireframe", source }),

    model: (src: string, o?: Omit<ParamsOf<ModelGeometry3D>, "src">): ModelGeometry3D =>
        ({ type: "modelGeometry", src, ...o }),

    /** A tuft of grass, or with `blades: 1` a blade, for `scatter` to cover a lawn with. */
    grass: (o?: GrassOptions3D): BufferGeometry3D => grassGeometry3D(o),

    /** Triangles a GPU program computed: marching cubes, hair. */
    gpu: (o: ParamsOf<GpuGeometry3D>): GpuGeometry3D => ({ type: "gpu", ...o }),
} as const;

// Code written for engine 1 stops with what to write instead, not with "is not a function".
for (const shape in MOVED_SHAPES) {
    Object.defineProperty(Geo, shape, { value: () => { throw new TypeError(`Geo has no "${shape}" any more: write \`${MOVED_SHAPES[shape]}\`, with \`Solid\` from "@motionscript/sdk/v2".`); } });
}

/** What {@link Mat.shader} takes beside its source. */
export type SurfaceOptions3D = ShaderOptions3D & MaterialCommon3D & Pick<SurfaceMaterial3D, "mirror" | "reach" | "coat" | "glass" | "ior">;

/** A builder's options split from what the shader reads. */
function withoutInputs<T extends ShaderOptions3D>(o: T | undefined): Omit<T, keyof ShaderOptions3D> {
    const { uniforms: _u, textures: _t, buffers: _b, ...rest } = o ?? ({} as T);
    return rest;
}

function shaderMaterial(source: string, options?: SurfaceOptions3D): SurfaceMaterial3D {
    return { type: "surface", ...withoutInputs(options), ...shaderSource3D("Mat.shader", source, options) };
}

function gone(kind: string): () => never {
    return () => { throw new TypeError(materialKindIssue3D(kind)); };
}

/**
 * Material descriptors, shareable values: one hoisted material across many meshes compiles one shader program instead
 * of N. {@link Mat.lit} is every surface there is, {@link Mat.shader} one of your own, in WGSL.
 */
export const Mat = {
    /**
     * A surface: what it is made of, and a group for each idea beyond that.
     *
     *   Mat.lit({ fill: "#7a1f12", roughness: 0.4, coat: { roughness: 0.05 } })
     */
    lit: (o?: ParamsOf<LitMaterial3D>): LitMaterial3D => ({ type: "lit", ...o }),
    normal: (o?: ParamsOf<NormalMaterial3D>): NormalMaterial3D => ({ type: "normal", ...o }),
    depth: (o?: ParamsOf<DepthMaterial3D>): DepthMaterial3D => ({ type: "depth", ...o }),
    points: (o?: ParamsOf<PointsMaterial3D>): PointsMaterial3D => ({ type: "points", ...o }),
    lineBasic: (o?: ParamsOf<LineBasicMaterial3D>): LineBasicMaterial3D => ({ type: "lineBasic", ...o }),
    lineDashed: (o?: ParamsOf<LineDashedMaterial3D>): LineDashedMaterial3D => ({ type: "lineDashed", ...o }),
    sprite: (o?: ParamsOf<SpriteMaterial3D>): SpriteMaterial3D => ({ type: "sprite", ...o }),
    shadow: (o?: ParamsOf<ShadowMaterial3D>): ShadowMaterial3D => ({ type: "shadow", ...o }),
    /**
     * A surface written in WGSL: `fn surface(in: SurfaceIn) -> Surface` (lit) or `fn shade(in: SurfaceIn) -> vec4f`
     * (its own colour), and an optional `fn vertex(in: VertexIn) -> Vertex`. Its uniforms are `struct Params`, read as
     * `u.<name>`; their values are free to animate, and a source change recompiles.
     *
     *   Mat.shader(RUST, { uniforms: { amount: s.amount } })
     */
    shader: shaderMaterial,
    /**
     * Photos on a model, from every side: what `motionscript wrap` made of them for this mesh, as two pictures.
     *
     *   Mat.wrapped({ color: "wraps/stump/color.jpg", map: "wraps/stump/map.png", relief: { photo: 0.004 } })
     *
     * What the photos do not show goes with them: `maps` for fine relief and roughness, `relief`, `emission`.
     */
    wrapped: wrapped3D,
    /** What fills a `volume`: `fn medium(in: VolumeIn) -> Medium`, marched, lit and shadowed for you. */
    volume: (source: string, o?: ShaderOptions3D & Pick<VolumeMaterial3D, "steps">): VolumeMaterial3D =>
        ({ type: "volume", ...withoutInputs(o), ...shaderSource3D("Mat.volume", source, o) }),
} as const;

for (const kind in MOVED_KINDS) Object.defineProperty(Mat, kind, { value: gone(kind) });

/** How any environment is seen. */
type EnvLook3D = Pick<EnvironmentData3D, "intensity" | "rotation" | "background" | "blur">;

/** What lights a scene from all around, for `ctx.environment`. */
export const Env = {
    /** A sky written in WGSL, `fn sky(dir: vec3f) -> vec3f` in linear HDR. Lit materials reflect it; `background: true` draws it behind the scene too. */
    shader: (source: string, o?: ShaderOptions3D & Pick<EnvironmentData3D, "intensity" | "background">): EnvironmentData3D =>
        ({ ...withoutInputs(o), shader: shaderSource3D("Env.shader", source, o) }),
    /** A 360° panorama: `.hdr` or `.exr` for real light, or a plain image. `sun: true` makes an outdoor sky's sun a light that casts shadows. */
    image: (src: string, o?: EnvLook3D & Pick<EnvironmentData3D, "sun">): EnvironmentData3D => ({ src, ...o }),
    /** Six cube faces, in three's order: +X, −X, +Y, −Y, +Z, −Z. */
    cube: (faces: readonly string[], o?: EnvLook3D & Pick<EnvironmentData3D, "sun">): EnvironmentData3D => ({ faces, ...o }),
    /**
     * A photo studio, painted from panels of light: a `layout` (`"product"`, `"portrait"`, `"rim"` or `"bright"`), or
     * `panels`, `floor` and `backdrop` of your own.
     *
     *   Env.studio({ layout: "rim", rotation: [0, 30, 0] })
     *   Env.studio({ panels: [{ position: [s.x, 3, 2], width: 2, height: 1, intensity: 12 }] })
     */
    studio: ({ layout, panels, floor, backdrop, ...look }: StudioOptions3D & EnvLook3D = {}): EnvironmentData3D =>
        ({ studio: studioData3D({ layout, panels, floor, backdrop }), ...look }),
} as const;

/** The air, for `ctx.fog`. */
export const Fog = {
    /** Thickening from `near` to `far` away from the camera. */
    linear: (o?: Pick<FogData3D, "color" | "near" | "far">): FogData3D => ({ ...o }),
    /** Thickening with the square of the distance. */
    exp: (o: Pick<FogData3D, "color"> & { density: number }): FogData3D => ({ ...o }),
    /** The whole scene's air written in WGSL, `fn medium(in: VolumeIn) -> Medium`, lit and shadowed. */
    volume: (source: string, o?: ShaderOptions3D & Pick<FogData3D, "steps" | "reach">): FogData3D =>
        ({ ...withoutInputs(o), shader: shaderSource3D("Fog.volume", source, o) }),
} as const;

/** Passes over the finished frame in linear HDR, for a viewport's `post`. */
export const Post = {
    /** Light bleeding from what is brighter than `threshold`. */
    bloom: (o?: { threshold?: number; strength?: number; radius?: number }): Extract<PostEffect3D, { type: "bloom" }> => ({ type: "bloom", ...o }),
    /** A line around each object. */
    outline: (o?: { color?: Color; thickness?: number }): Extract<PostEffect3D, { type: "outline" }> => ({ type: "outline", ...o }),
    /** Screen-space reflections on glossy surfaces, `reach` metres long. */
    ssr: (o?: { strength?: number; reach?: number; thickness?: number }): Extract<PostEffect3D, { type: "ssr" }> => ({ type: "ssr", ...o }),
    /** A pass of your own, `fn post(in: PostIn) -> vec4f`. */
    shader: (source: string, o?: ShaderOptions3D): Extract<PostEffect3D, { type: "shader" }> =>
        ({ type: "shader", ...shaderSource3D("Post.shader", source, o) }),
} as const;

for (const [name, message] of Object.entries(NO_PASS)) Object.defineProperty(Post, name, { value: () => { throw new TypeError(message); } });

/** Texture descriptors. {@link Tex.image} takes a manifest path loaded through the ordinary image pipeline (pixels resident before the frame draws); a bare string works anywhere a texture is expected, so it is only needed for sampler options. */
export const Tex = {
    image: (src: string, o?: TextureOptions3D): ImageTexture3D => ({ src, ...o }),
    /** A texture from raw RGBA8888 bytes — gradient ramps, noise, LUTs. */
    data: (
        data: ArrayLike<number>,
        width: number,
        height: number,
        o?: TextureOptions3D & { revision?: number },
    ): DataTexture3D => ({ data, width, height, ...o }),
    /**
     * A texture painted from Motion Script's own 2D output, the bridge onto 3D geometry. `source` is a **value**: a
     * built `Graphics2D`, or a `Node2D` subtree for real layout, shaped `Text` or a loaded `Image`.
     *
     *   const scope = new Graphics2D().line({ points: trace(phase()) }).stroke(…);
     *   g3.plane({ fill: scope });                        // sized for you
     *
     *   const stats = new Rect({ flow: "vertical", padding: 48, children: [Text({ text: "CPU" })] });
     *   g3.plane({ fill: Tex.surface(stats, { width: 1024, height: 640 }) });
     *
     * `width`/`height` are the buffer's resolution, default 512 (a source handed straight to `fill` gets the same
     * defaults, so the builder is only for pinning a resolution or sampler option). **Hoist the source**: see {@link SurfaceTexture3D}.
     */
    surface: (
        source: SurfaceSource3D,
        o?: TextureOptions3D & { width?: number; height?: number; maxPixelRatio?: number },
    ): SurfaceTexture3D => ({
        width: 512,
        height: 512,
        ...o,
        source,
    }),
    /** A texture computed on the GPU, `fn texel(in: TexelIn) -> vec4f` per pixel, for a shader's `textures`. */
    shader: (source: string, o: ShaderOptions3D & TextureOptions3D & { width: number; height: number }): GpuTextureRef3D =>
        shaderTexture3D(source, o),
} as const;

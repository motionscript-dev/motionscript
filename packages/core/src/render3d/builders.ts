import { studioData3D, type StudioOptions3D } from "./studio";
import type {
    BoxGeometry3D, BufferGeometry3D, CapsuleGeometry3D, CircleGeometry3D,
    ConeGeometry3D, CylinderGeometry3D, EdgesGeometry3D, ExtrudeGeometry3D,
    Geometry3D, GpuGeometry3D, LatheGeometry3D, ModelGeometry3D, ParametricGeometry3D,
    PlaneGeometry3D, PolyhedronGeometry3D, RingGeometry3D, SphereGeometry3D,
    TorusGeometry3D, TorusKnotGeometry3D, TubeGeometry3D, WireframeGeometry3D,
} from "./geometry";
import type { Color } from "@/attributes/shape/fill/color/parser";
import { shaderTexture3D, type GpuTextureRef3D } from "./gpu";
import type {
    BasicMaterial3D, DepthMaterial3D, LambertMaterial3D, LineBasicMaterial3D,
    LineDashedMaterial3D, MatcapMaterial3D, NormalMaterial3D, PhongMaterial3D,
    MaterialCommon3D, PhysicalMaterial3D, PointsMaterial3D, ShadowMaterial3D,
    SpriteMaterial3D, StandardMaterial3D, SurfaceMaterial3D, ToonMaterial3D, VolumeMaterial3D,
} from "./material";
import type { EnvironmentData3D, FogData3D, PostEffect3D } from "./scene-settings";
import { shaderSource3D, type ShaderOptions3D } from "./shader";
import type { DataTexture3D, ImageTexture3D, SurfaceSource3D, SurfaceTexture3D, TextureOptions3D } from "./texture";

/** A descriptor's own params, with the `type` discriminant removed. */
type ParamsOf<T> = Omit<T, "type">;

/**
 * Geometry descriptors: plain values, so hoist one and share it across meshes; the renderer dedupes by identity,
 * uploading a shared geometry to the GPU once.
 *
 *   const brick = Geo.box({ width: 1, height: 0.5, depth: 0.5 });
 *   g.mesh(brick, red, { position: [0, 0, 0] })
 *    .mesh(brick, red, { position: [1, 0, 0] });   // same GPU buffer
 */
export const Geo = {
    box: (o?: ParamsOf<BoxGeometry3D>): BoxGeometry3D => ({ type: "box", ...o }),
    sphere: (o?: ParamsOf<SphereGeometry3D>): SphereGeometry3D => ({ type: "sphere", ...o }),
    plane: (o?: ParamsOf<PlaneGeometry3D>): PlaneGeometry3D => ({ type: "plane", ...o }),
    cylinder: (o?: ParamsOf<CylinderGeometry3D>): CylinderGeometry3D => ({ type: "cylinder", ...o }),
    cone: (o?: ParamsOf<ConeGeometry3D>): ConeGeometry3D => ({ type: "cone", ...o }),
    torus: (o?: ParamsOf<TorusGeometry3D>): TorusGeometry3D => ({ type: "torus", ...o }),
    torusKnot: (o?: ParamsOf<TorusKnotGeometry3D>): TorusKnotGeometry3D => ({ type: "torusKnot", ...o }),
    circle: (o?: ParamsOf<CircleGeometry3D>): CircleGeometry3D => ({ type: "circle", ...o }),
    ring: (o?: ParamsOf<RingGeometry3D>): RingGeometry3D => ({ type: "ring", ...o }),
    capsule: (o?: ParamsOf<CapsuleGeometry3D>): CapsuleGeometry3D => ({ type: "capsule", ...o }),

    tetrahedron: (o?: Omit<ParamsOf<PolyhedronGeometry3D>, "shape">): PolyhedronGeometry3D =>
        ({ type: "polyhedron", shape: "tetrahedron", ...o }),
    octahedron: (o?: Omit<ParamsOf<PolyhedronGeometry3D>, "shape">): PolyhedronGeometry3D =>
        ({ type: "polyhedron", shape: "octahedron", ...o }),
    icosahedron: (o?: Omit<ParamsOf<PolyhedronGeometry3D>, "shape">): PolyhedronGeometry3D =>
        ({ type: "polyhedron", shape: "icosahedron", ...o }),
    dodecahedron: (o?: Omit<ParamsOf<PolyhedronGeometry3D>, "shape">): PolyhedronGeometry3D =>
        ({ type: "polyhedron", shape: "dodecahedron", ...o }),

    extrude: (o: ParamsOf<ExtrudeGeometry3D>): ExtrudeGeometry3D => ({ type: "extrude", ...o }),
    lathe: (o: ParamsOf<LatheGeometry3D>): LatheGeometry3D => ({ type: "lathe", ...o }),
    tube: (o: ParamsOf<TubeGeometry3D>): TubeGeometry3D => ({ type: "tube", ...o }),

    /** Raw vertex buffers — any mesh you can compute. */
    buffer: (o: ParamsOf<BufferGeometry3D>): BufferGeometry3D => ({ type: "buffer", ...o }),
    /** A surface sampled over a `[0,1]²` grid. Sugar over {@link Geo.buffer}. */
    parametric: (o: ParamsOf<ParametricGeometry3D>): ParametricGeometry3D => ({ type: "parametric", ...o }),

    /** The hard edges of another geometry — a clean outline, no triangulation diagonals. */
    edges: (source: Geometry3D, o?: Omit<ParamsOf<EdgesGeometry3D>, "source">): EdgesGeometry3D =>
        ({ type: "edges", source, ...o }),
    /** Every triangle edge of another geometry. */
    wireframe: (source: Geometry3D): WireframeGeometry3D => ({ type: "wireframe", source }),

    model: (src: string, o?: Omit<ParamsOf<ModelGeometry3D>, "src">): ModelGeometry3D =>
        ({ type: "modelGeometry", src, ...o }),

    /** Triangles a GPU program computed: marching cubes, hair, grass. */
    gpu: (o: ParamsOf<GpuGeometry3D>): GpuGeometry3D => ({ type: "gpu", ...o }),
} as const;

/** What {@link Mat.shader} takes beside its source. */
export type SurfaceOptions3D = ShaderOptions3D & MaterialCommon3D & Pick<SurfaceMaterial3D, "mirror" | "reach">;

/** A builder's options split from what the shader reads. */
function withoutInputs<T extends ShaderOptions3D>(o: T | undefined): Omit<T, keyof ShaderOptions3D> {
    const { uniforms: _u, textures: _t, buffers: _b, ...rest } = o ?? ({} as T);
    return rest;
}

function shaderMaterial(source: string, options?: SurfaceOptions3D): SurfaceMaterial3D {
    return { type: "surface", ...withoutInputs(options), ...shaderSource3D("Mat.shader", source, options) };
}

/** Material descriptors, shareable values: one hoisted material across many meshes compiles one shader program instead of N. Prefer {@link Mat.standard}; {@link Mat.physical} only for clearcoat, transmission, sheen or iridescence (costlier per pixel); {@link Mat.shader} is a surface of your own, in WGSL. */
export const Mat = {
    basic: (o?: ParamsOf<BasicMaterial3D>): BasicMaterial3D => ({ type: "basic", ...o }),
    standard: (o?: ParamsOf<StandardMaterial3D>): StandardMaterial3D => ({ type: "standard", ...o }),
    physical: (o?: ParamsOf<PhysicalMaterial3D>): PhysicalMaterial3D => ({ type: "physical", ...o }),
    phong: (o?: ParamsOf<PhongMaterial3D>): PhongMaterial3D => ({ type: "phong", ...o }),
    lambert: (o?: ParamsOf<LambertMaterial3D>): LambertMaterial3D => ({ type: "lambert", ...o }),
    toon: (o?: ParamsOf<ToonMaterial3D>): ToonMaterial3D => ({ type: "toon", ...o }),
    normal: (o?: ParamsOf<NormalMaterial3D>): NormalMaterial3D => ({ type: "normal", ...o }),
    depth: (o?: ParamsOf<DepthMaterial3D>): DepthMaterial3D => ({ type: "depth", ...o }),
    matcap: (o?: ParamsOf<MatcapMaterial3D>): MatcapMaterial3D => ({ type: "matcap", ...o }),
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
    /** What fills a `volume`: `fn medium(in: VolumeIn) -> Medium`, marched, lit and shadowed for you. */
    volume: (source: string, o?: ShaderOptions3D & Pick<VolumeMaterial3D, "steps">): VolumeMaterial3D =>
        ({ type: "volume", ...withoutInputs(o), ...shaderSource3D("Mat.volume", source, o) }),
} as const;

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
    /** Contact shadows in creases, `radius` world units deep. */
    ssao: (o?: { radius?: number; intensity?: number }): Extract<PostEffect3D, { type: "ssao" }> => ({ type: "ssao", ...o }),
    /** Depth of field around `focus`, a distance from the camera. */
    dof: (o?: { focus?: number; aperture?: number; maxBlur?: number }): Extract<PostEffect3D, { type: "dof" }> => ({ type: "dof", ...o }),
    /** A line around each object. */
    outline: (o?: { color?: Color; thickness?: number }): Extract<PostEffect3D, { type: "outline" }> => ({ type: "outline", ...o }),
    /** Screen-space reflections on glossy surfaces, `reach` world units long. */
    ssr: (o?: { strength?: number; reach?: number; thickness?: number }): Extract<PostEffect3D, { type: "ssr" }> => ({ type: "ssr", ...o }),
    /** A pass of your own, `fn post(in: PostIn) -> vec4f`. */
    shader: (source: string, o?: ShaderOptions3D): Extract<PostEffect3D, { type: "shader" }> =>
        ({ type: "shader", ...shaderSource3D("Post.shader", source, o) }),
} as const;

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

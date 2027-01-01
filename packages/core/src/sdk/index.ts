// The curated public surface: published as `@motionscript/sdk`, a one-line passthrough of
// `@motionscript/core/sdk` (this file). A deliberate subset of core's root barrel (`../index.ts`): no
// `Engine`/`Session`/platform seams, no `@internal` descriptor plumbing. Every export is named from its
// declaring sub-barrel, never a wildcard, so nothing internal leaks by accident.

// A lone still or composition is sugar for a one-track project (`asProjectDocument`).
export {
    isProjectDocument,
    asProjectDocument,
    documentDuration,
    commandSpan,
    hasTimeline,
    nodeSpan,
    effectiveSpan,
    untimed,
    ROOT_NODE_ID,
} from '../document';
export type {
    ProjectDocument,
    Track,
} from '../document';
// `resolveProjectDocument`/`placeTracks` live in `../runtime` but are deep-imported from their files: the
// runtime barrel also carries `Engine`/`Session` and is never a source here.
export { resolveProjectDocument } from '../runtime/session';
export { placeTracks } from '../runtime/placement';
export type { TrackSpan } from '../runtime/placement';
export type {
    ThemeTokens,
    ThemeSource,
    FinishTokens,
    NodeStyle,
    ColorTokens,
    Typography,
    TypographyPreset,
} from '../project';
// The conventional token names kits' defaults name, and the `var(--name, fallback)` form they name them in.
export { THEME_COLOR_NAMES, THEME_TEXT_NAMES, THEME_STYLE_NAMES, seriesColor, themeColor } from '../project';
export type { ThemeColorName, ThemeTextName, ThemeStyleName } from '../project';
export type { NodeTime, AttachScope } from '../components/trees';
export type { BoxBounds, Extents } from '../layout';

export type {
    ImageMeta,
    VideoMeta,
    AudioMeta,
    FontMeta,
    AssetMeta,
    AssetManifest,
} from '../assets';

export {
    validateDocument,
    assertValidDocument,
    // Saved documents carry the format they were written in; these bring one forward, and a host rewriting stored
    // node rows calls `migrateNodeProps`.
    DOCUMENT_FORMAT_VERSION,
    DocumentTooNewError,
    documentFormatVersion,
    migrateDocument,
    migrateNodeProps,
    currentNodeStyle,
    missingNodeOf,
    // Not a singleton: what a document can name is a property of the registry compiling it.
    Registry,
} from '../document';
// The shader-pack vocabulary lives beside the fill/shader attribute machinery, not in `../document`.
export {
    normalizeShaderPack,
    resolveShaderProperties,
    isKnownShaderProperty,
} from '../attributes';
export type {
    RegistryOptions,
    NodeTypeMap,
    ShaderPackMap,
    NodeTypeRecord,
    NodeCommandEntry,
    VisualDocument,
    ClipDocument,
    StillDocument,
    CompositionDocument,
    AudioDocument,
    NodeSpec,
    TimedNodeSpec,
    NodeSpan,
    CommandSpec,
    EaseSpec,
    LoopSpec,
    LoopDirection,
    VariableSpec,
    ValidationIssue,
    ValidationResult,
    ValidateOptions,
    DocumentChange,
    DocumentMigrationResult,
    PropMigration,
    PropNote,
    MissingNodeInfo,
    NodeConstructor,
    CommandFactory,
    CommandTypeEntry,
    VariableCommandFactory,
    VariableLerp,
    VariableTarget,
} from '../document';
export type {
    Shader,
    FillShader,
    BrushShader,
    EffectShader,
    ShaderProperty,
    KnownShaderProperty,
    ShaderPropertyValues,
} from '../attributes';

// `expressionOps` carries recognition, parsing and compiling, so a host can lint or rewrite an expression
// without reimplementing the grammar.
export { expressionOps, ExpressionError } from '../document';
export type {
    ParsedExpression,
    ExpressionNode,
    ExpressionDialect,
    VariableResolver,
} from '../document';

// A component is one object literal; behaviour is spread in from modules (`...Paint.state`) and their helpers
// called (`Paint.draw`). See `packages/core/docs/why.md#node-types-are-factory-specs-not-decorated-classes`.
export { component2d } from '../components/factory/component2d';
export { componentAudio } from '../components/factory/component-audio';
export { component3d } from '../components/factory/component3d';
export { commandsFor } from '../components/factory/commands-for';
export { Types } from '../components/factory/types';
// A component names its data and never fetches; the engine has it there before the frame is drawn.
export { Data } from '../data';
export type { CollectionSpec, Columns, ColumnNames, ColumnType, DataAnswer, DataAnswers, DataCollection, DataItem, DataNeeds, DataSource, DataValues, RowOf } from '../data';
export type { DataInput } from '../components/factory/types';
export { provides } from '../components/factory/api';
export * as Paint from '../components/modules/paint';
export * as Flow from '../components/modules/flow';
export * as Shapes from '../components/modules/shapes';
export * as Aim from '../components/modules/aim';
// The face text is set in: its entries inherit from the nearest provider.
export * as Typeface from '../components/modules/text-style';
export * as TextLayout from '../components/modules/text-layout';
// A mesh's surface: the material entries, and the mesh drawn with them.
export * as Material from '../components/modules/material';
// A custom 3D node's paint: the 2D `fill` and `stroke` entries, as a material and as lines.
export * as Paint3D from '../components/modules/paint3d';
// A viewport onto 3D children: the default camera and lights, the grid, the render settings.
export * as View3D from '../components/modules/view3d';
export type { Attribute, EntryOptions, ExtentOptions, FillEntryOptions, PaintAttribute, NumberOptions, TextOptions } from '../components/factory/types';
export type { StyleGroups, StyleInput, StyleOptions, StyleShape, StyleValues } from '../components/factory/style';
export type {
    Box2DState, BoxAudioState, CallProps, ChildView, Children2D, Component, Element, Entry, InOf, Inputs, LoadTask, Loader,
    Measurer, MergePaint, RepeatCopy, TileAxis, NodeOf, NodeView, OutOf, Piece, Placement2D, Provided, SoundOptions, StateSpec,
    Timeline, Type, Values, Writes,
    // Named in every component's type, so a package exporting one can declare it.
    Merge, BuiltNode,
    // What `render` is handed; `RenderContext2D` is the renderer's.
    RenderContext2D as RenderContext,
    CallProps3D, Placement3DProps, Transform3DState, Handle, LayoutBox, Inside3D,
    // What a 3D `render` is handed; `RenderContext3D` is the renderer's.
    RenderContext3D as SceneContext,
} from '../components/factory/api';

// Types only: a node type is a component, never a subclass.
export type { Node, Node2D } from '../components/trees';
export {
    // A clip's root container: layout frame, background paint and camera in
    // one node. Every track builds into one sized to the viewport.
    Canvas2D,
    // Reaching another node by the id a `nodeRef` prop holds, and reading where it sits.
    findNode2D,
    frameIn,
} from '../components/trees';
export { Provider, ThemeProvider } from '../components/builtins/providers/providers';
export type {
    NodeProps,
    Node2DProps,
    // A slot a layout puts each child in beyond its box — see `Node2D._placementOf`.
    ChildPlacement,
    // A parent's own coordinates for its children's `x`/`y` — see `Node2D._planeOf`.
    ChildPlane,
    // A point an editor can drag to set a `Vector2` prop — see `Node2D._handles`.
    NodeHandle,
    Canvas2DProps,
    NodeConfig,
    NodeChildren,
    NodeDimension,
} from '../components/trees';
export type { ProviderProps, ThemeProviderProps } from '../components/builtins/providers/providers';

export {
    Rect,
    Ellipse,
    Path,
    // The document's `"path"`: its `data` is in the unit space of its own box,
    // where `Path` draws its `d` at face value.
    PathShape,
    Polygon,
    Polygram,
    Triangle,
    RightTriangle,
    Star,
} from '../components/builtins/geometry/geometry';
export { BooleanGroup, MaskGroup } from '../components/builtins/geometry/composite';
export { Sketch } from '../components/builtins/geometry/sketch';
export type { SketchProps } from '../components/builtins/geometry/sketch';
export type { SketchPoint, SketchInk, SketchEraser, SketchStrokeInput, SketchStroke, SketchPace } from '../components/builtins/geometry/sketch-ink';
export type {
    PaintProps,
    ShapeProps,
    RectProps,
    FlexSize,
    EllipseProps,
    PathProps,
    PathShapeProps,
    PolygonProps,
    PolygramProps,
} from '../components/builtins/geometry/geometry';
export type { BooleanGroupProps, MaskGroupProps } from '../components/builtins/geometry/composite';
// The operation/mode vocabularies behind `Boolean`/`Mask` are attribute types,
// not node-prop types.
export type {
    BooleanOperation,
    MaskMode,
    MaskOptions,
} from '../attributes';

export {
    Camera,
    // The stage's 2.5D camera for one subtree: its children orbited in depth.
    OrbitCamera,
    RotatedBox,
} from '../components/builtins/layout/layout';
export type {
    CameraProps,
    OrbitCameraProps,
} from '../components/builtins/layout/layout';
// Its children drawn again and again, each copy one step further.
export { Repeater, repeaterCopies } from '../components/builtins/layout/repeater';
export type { RepeaterProps, RepeaterStep } from '../components/builtins/layout/repeater';
// Its children as layers, back to front, sliding against one scroll by their own shares.
export { Parallax, parallaxSpeed } from '../components/builtins/layout/parallax';
export type { ParallaxLayers, ParallaxProps } from '../components/builtins/layout/parallax';

export { Text, NumberNode, DefaultTextStyle } from '../components/builtins/text/text';
export type {
    TextProps,
    NumberProps,
    DefaultTextStyleProps,
} from '../components/builtins/text/text';
// How a number is written.
export { Format } from '../components/builtins/text/number-pattern';
export type { CurrencyFormat, NumberFormat, PatternFormat, PercentFormat, PlainFormat } from '../components/builtins/text/number-pattern';
export { textOps, letterOps } from '../attributes';
// How a flat colour becomes a surface, in 2D (`finishFill`) and on a mesh a component shades itself (`finishWgsl`).
export { finishOps, finishFill } from '../attributes';
export type { Finish, FinishDefinition, FinishResolved } from '../attributes';
export { FINISH_PARAMS, finishMaterial, finishUniforms, finishWgsl, PLAIN_FINISH } from '../render3d/finish3d';
export type { FinishMaterialOptions } from '../render3d/finish3d';
export type { LetterGroup } from '../attributes';
// When each piece of a staggered animation moves, as `staggerIn` and `staggerChildrenIn` play it.
export { STAGGER_ORDERS, staggerProgress, staggerRanks, staggerSchedule } from '../components/modules/stagger';
export type { StaggerOrder, StaggerWindow } from '../components/modules/stagger';
export type {
    LetterPose,
    LetterRange,
    LetterUnit,
    TextStyle,
    TextAlign,
    VerticalAlign,
    TextDecoration,
    TextCase,
    TextRun,
    FontStyle,
} from '../attributes';

export { Video } from '../components/builtins/media/media';
export type {
    VideoProps,
    VideoSegment,
} from '../components/builtins/media/media';

// Levels are `Param`, so a fade is a ramp or transition rather than a `to()`: sound is scheduled once, ahead
// of time.
export type { NodeAudio } from '../components/trees';
export { AudioBus, SoundNode } from '../components/builtins/audio/audio';
export {
    Sound,
    AudioEffects,
    ramp,
    hold,
    isRamp,
} from '../attributes';
export type {
    NodeAudioProps,
} from '../components/trees';
export type { AudioBusProps, SoundNodeProps } from '../components/builtins/audio/audio';
export type {
    SoundProps,
    AudioRequest,
    AudioBusStop,
    AudioEffect,
    AudioEffectsInput,
    AudioTransition,
    Param,
    Ramp,
    RampKey,
} from '../attributes';

// One 3D node; everything inside it is described with `Graphics3D`. `Surface2D` is the 2D to 3D bridge: a
// child of `Canvas3D` whose 2D content is rasterized offscreen and bound to a material by `Tex.surface(name)`.
export { Canvas3D } from '../components/builtins/three/canvas3d';
export type { Node3D } from '../components/trees';
export { Callout3D, type Callout3DProps } from '../components/builtins/three/callout3d';
export { Sketch3D, type Sketch3DProps } from '../components/builtins/three/sketch3d';
// The 3D scene graph: components, each placed by its transform.
export {
    Group3D,
    Mesh3D,
    Box3D, Sphere3D, Plane3D, Cylinder3D, Cone3D, Torus3D,
    Circle3D, Ring3D, Capsule3D, Polyhedron3D, Extrude3D, Lathe3D, Tube3D,
    Instances3D, Scatter3D, Points3D, Line3D, Sprite3D, Model3D,
} from '../components/builtins/three/three';
export {
    Graphics3D,
    Scene3D,
    RenderContext3D,
    Geo,
    Mat,
    Light,
    Lighting,
    Mask,
    Tone,
    Tex,
    Env,
    Fog,
    Post,
    // GPU programs: buffers and grids computed in WGSL, and simulations a scene can be scrubbed through.
    Buf,
    Gpu,
    // What a geometry is built of: shapes, cut, joined, repeated and worked on.
    Solid,
    lerpVector3,
    lerpEuler3,
    slerpQuaternion,
    quaternionFromEuler,
    normalizeQuaternion,
    resolveVector3,
    evaluateParametric,
    resolveSurfaceSource,
    isGradientFill3D,
    resolveFill3D,
    resolveCameraPlacement,
    resolveIndirect3D,
    resolveShadows3D,
    shadowCasts,
    shadowReceives,
    checkMaterialLayers3D,
    MAX_MATERIAL_LAYERS,
} from '../render3d';
export type { Canvas3DProps } from '../components/builtins/three/canvas3d';
export type {
    StageLight3D, StageLightType3D, StageLightResolved3D,
} from '../components/modules/lights3d';
export type { FocusValue3D, StageFocus3D } from '../components/modules/lens3d';
export type { EnvironmentEntryValue3D, StageEnvironment3D, StageEnvironmentType3D } from '../components/modules/environment3d';
export type { FogEntryValue3D, StageFog3D, StageFogType3D } from '../components/modules/fog3d';
export type { PostEntryValue3D } from '../components/modules/post3d';
export type { StageShader3D, StageShaderResolved3D } from '../components/modules/shader3d';
export type {
    // A 3D parent's own coordinates for its children's position: see `Node3D._spaceOf`.
    ChildSpace3D,
    // A size along one axis of a 3D component: a number, or `"fill"` for its parent's inside box there.
    Extent3D, Axis3D,
    Node3DProps,
} from '../components/trees';
export type {
    Group3DProps, Mesh3DProps, Material3DProps,
    Box3DProps, Sphere3DProps, Plane3DProps, Cylinder3DProps, Cone3DProps,
    Torus3DProps, Circle3DProps, Ring3DProps, Capsule3DProps,
    Polyhedron3DProps, Extrude3DProps, Lathe3DProps, Tube3DProps,
    Instances3DProps, Scatter3DProps, Points3DProps, Line3DProps, Sprite3DProps, Model3DProps,
} from '../components/builtins/three/three';
export type {
    Node3DRenderState,
    Graphics3DOp,
    Scene3DOp,
    Vector3,
    Vector3Input,
    Euler3,
    EulerOrder,
    Quaternion,
    Transform3D,
    Shadow3D,
    ShadowParts3D,
    ToneData3D,
    Faces3D,
    Blend3D,
    LightingData3D,
    RealisticLighting3D,
    ShaderLighting3D,
    StageShaderLighting3D,
    ToonLighting3D,
    UnlitLighting3D,
    Segments3D,
    Sweep3D,
    Bevel3D,
    BoxShape3D, SphereShape3D, CylinderShape3D, ConeShape3D, TorusShape3D, TorusKnotShape3D, CapsuleShape3D, PolyhedronShape3D,
    PlaneShape3D, CircleShape3D, RingShape3D, LatheShape3D, TubeShape3D, ExtrudeShape3D, SweepShape3D, LoftShape3D,
    SolidArg, SolidAxis, SolidUv, SolidFaces, SolidStepOptions, SolidShapeOptions, SolidOutline, SolidPath, SolidSection, SolidText,
    SolidJoinOptions, SolidMirrorOptions, SolidArrayOptions, SolidRadialOptions, SolidAlongOptions,
    SolidBevelOptions, SolidInsetOptions, SolidShellOptions, SolidifyOptions, SolidSubdivideOptions, SolidBendOptions, SolidTwistOptions,
    SolidTaperOptions, SolidDisplaceOptions, SolidSimplifyOptions, SolidCutawayOptions,
    SolidStepData, SolidRecipe, SolidData3D,
    SculptShape3D, SculptEdit, SculptArg, SculptForm, SculptTube, SculptWork,
    SculptEditOptions, SculptFormOptions, SculptLine, SculptPlace, SculptStampPlace,
    Fill3D,
    Geometry3D,
    BufferGeometry3D,
    GpuGeometry3D,
    GrassOptions3D,
    On3D,
    ScatterGiven3D,
    ScatterMask3D,
    ScatterOptions3D,
    ScatterRange3D,
    ScatterStance3D,
    ScatterThing3D,
    ScatterWind3D,
    Material3D,
    LitMaterial3D,
    MaterialParts3D,
    MaterialPartsInput3D,
    MaterialMaps3D,
    MaterialOptions3D,
    DataTexture3D,
    Relief3D,
    Coat3D,
    Sheen3D,
    Subsurface3D,
    Glass3D,
    Brushed3D,
    Film3D,
    Mirror3D,
    MaterialCommon3D,
    MaterialLayer3D,
    LayerMaterial3D,
    Mask3D,
    MaskNoise3D,
    MaskType3D,
    RegionMask3D,
    TopMask3D,
    FoldMask3D,
    NoiseMask3D,
    PictureMask3D,
    ShaderMask3D,
    StageShaderMask3D,
    CurveTone3D,
    ShaderTone3D,
    StageShaderTone3D,
    CheckedMaterialLayers3D,
    ResolvedMaterialLayer3D,
    SurfaceMaterial3D,
    SurfaceOptions3D,
    VolumeMaterial3D,
    MeshShorthand3D,
    PointsShorthand3D,
    // What `Mesh3D.materialShorthand()` returns: a mesh node of your own overrides it.
    MaterialBesideFill3D,
    MaterialShorthand3D,
    Uniform3D,
    Texture3D,
    TextureOptions3D,
    SurfaceTexture3D,
    SurfaceSource3D,
    ResolvedSurfaceSource,
    LightData3D,
    ShaderLight3D,
    ShaderShadow3D,
    StageShaderLight3D,
    AmbientLight3D,
    SunLight3D,
    SkyLight3D,
    LampLight3D,
    SpotLight3D,
    SoftBoxLight3D,
    Lens3D,
    CameraData3D,
    FogData3D,
    DistanceFog3D,
    ThickFog3D,
    VolumeFog3D,
    Environment3D,
    StudioEnvironment3D,
    ImageEnvironment3D,
    ShaderEnvironment3D,
    StudioData3D,
    StudioLayout3D,
    StudioOptions3D,
    StudioPanel3D,
    Shadows3D,
    ShadowSettings3D,
    Clock3D,
    Indirect3D,
    IndirectSettings3D,
    ToneSettings3D,
    PostEffect3D,
    ShaderInputs3D,
    ShaderOptions3D,
    ShaderSource3D,
    ShaderUniforms3D,
    GpuBufferRef3D,
    GpuTextureRef3D,
    GpuBufferSpec3D,
    GpuGridSpec3D,
    GpuGridFormat3D,
    GpuTopology3D,
    GpuPass3D,
    GpuKernelPass3D,
    GpuTexelPass3D,
    GpuElementPass3D,
    GpuDrawPass3D,
    GpuScenePass3D,
    GpuInputs3D,
    GpuSurface3D,
    GpuSurfaceSpec3D,
    GpuProgram3D,
    GpuProgramOptions3D,
    GpuSimOptions3D,
    LineMode3D,
    LineStroke3D,
    WeightUnit3D,
    ModelAnimation3D,
} from '../render3d';

export {
    Graphics2D,
    PathBuilder,
    Clip,
    toPathString,
} from '../render';
export type {
    RenderContext2D,
    RenderPass2D,
    MeasureContext2D,
    TextBlockSource,
    // One recorded entry of `Graphics2D.ops()`.
    GraphicsOp,
    PathData,
    PathCommand,
    PathBounds,
    EllipseArc,
} from '../render';
// What a node's `declareAssets` declares into, and the async load a `loader` takes.
export type { AssetScope, LoadIssue, LoaderFn } from '../assets';

export {
    Fills,
    parseColor,
    resolveFill,
    fillOps,
    colorOps,
} from '../attributes';
export type {
    Fill,
    FillChain,
    FillOptions,
    VideoFillOptions,
    // Placement of an image/video source inside the shape it paints:
    // `crop` -> `fit` -> `zoom` -> `anchor`, plus the raw-matrix escape hatch.
    MediaPlacementOptions,
    ImageFit,
    ImageCrop,
    ImageMatrix,
    FillResolved,
    FillType,
    FillLimits,
    // A custom WGSL shader as a fill. Uniforms are keyed by their declared
    // name, and a `ShaderTexture` is an image it samples.
    ShaderFillProp,
    ShaderFillResolved,
    ShaderTexture,
    ShaderUniformRecord,
    FractalNoiseBasis,
    // The colour type every fill, stroke, shadow and 3D material accepts —
    // a CSS string (incl. `oklch()`, theme tokens, `"white/10"`) or a
    // pre-normalized RGBA tuple.
    Color,
    NormalizedColor,
    BlendMode,
    FillSpace,
} from '../attributes';

export {
    resolveStroke,
    strokeOps,
    Brushes,
    brushOps,
    brushSeed,
    STAMP_TIPS,
    STAMP_GRAINS,
    profileOps,
    resolveShadow,
    shadowOps,
    resolveCorners,
    cornerRadiusOps,
    cornerStyleOps,
    // Parsing, measuring, sampling, trimming and morphing a path, and the
    // anchor model (`VectorPath`) a pen tool edits.
    pathOps,
} from '../attributes';
export type {
    PathSampler,
    PathAnchor,
    PathSubpath,
    VectorPath,
    Stroke,
    StrokeProp,
    StrokeAlign,
    StrokeCap,
    StrokeMarker,
    StrokeEnd,
    StrokeJoin,
    StrokeResolved,
    Brush,
    BrushArt,
    BrushArtResolved,
    BrushProp,
    BrushResolved,
    BrushShape,
    BrushType,
    NibBrushProp,
    RoughBrushProp,
    StretchBrushProp,
    PatternBrushProp,
    ScatterBrushProp,
    StampBrushProp,
    BristleBrushProp,
    WashBrushProp,
    ShaderBrushProp,
    GrainProp,
    GrainResolved,
    StampGrain,
    StampTip,
    WidthPreset,
    WidthProfile,
    WidthProfileResolved,
    WidthStop,
    WidthStopResolved,
    Shadow,
    ShadowProp,
    ShadowResolved,
    Corners,
    CornerStyle,
    CornerStyleResolved,
    CornerRadiusResolved,
    // What a rect's `cornerRadius` and `cornerStyle` take, before they resolve.
    RectCornerRadius,
    RectCornerStyle,
    NodeEffect,
} from '../attributes';

// `flowOps` is the layout a container runs on its children, as plain data in and boxes out, so a custom node
// can lay out what it draws the same way.
export {
    lerpVector2,
    sizeInputOps,
    insetsOps,
    alignmentOps,
} from '../attributes';
// `flowOps` itself is the layout package's, not the attribute layer's —
// `../attributes`'s own `./layout` only carries Vector2/Size2D/Insets/Alignment.
export { flowOps } from '../layout';
export type {
    Vector2,
    Size2D,
    Insets,
    // What a `padding`-style prop accepts, before `insetsOps` resolves it.
    InsetsProps,
    InsetsResolved,
    AlignmentKey,
    Alignment,
} from '../attributes';
export type {
    FlowMode,
    GapSize,
    FlowResolved,
    FlowProps,
    FlowSettings,
    LayoutItem,
    FlowSpace,
    FlowMeasure,
    FlowLine,
    // What an overriding `measure(constraints, scope)` is handed.
    SizeConstraints,
} from '../layout';

// `space3dOps` is the camera's own projection, for a host drawing over the picture rather than keeping a copy.
// `SpaceCamera` is what a node returns from `_spaceCamera()` to open a 2.5D space.
export { space3dOps } from '../attributes/layout/space3d';
export type { LookAt, SpaceCamera, SpaceCameraProps, SpacePoint } from '../attributes/layout/space3d';

// `describeEffect`/`effectDescriptors` describe each built-in effect's fields as plain JSON, so a host builds
// its effect UI from the engine.
export { describeEffect, effectDescriptors } from '../attributes';
export type {
    EffectDescriptor,
    EffectParamDescriptor,
    EffectParamKind,
    EffectParamUnit,
    EffectParamControl,
    EffectGroup,
    EffectJson,
} from '../attributes';
export {
    Effects,
    EffectChain,
    Adjustments,
    VideoAdjustments,
    AdjustmentChain,
    VideoAdjustmentChain,
} from '../attributes';

export type {
    /** The `effects` prop type — what a node actually accepts. */
    Effect,
    EffectMode,
    EffectAxis,
    EffectSurface,
    EffectOptions,
    /** What an image fill's `preset.adjustments` accepts — one, a list, or a chain. */
    ImageAdjustment,
    VideoAdjustment,
    /** The node effects that also work as a media adjustment — see {@link Adjustments}. */
    EffectAdjustment,
    MediaAdjustment,
    VideoOnlyAdjustment,
} from '../attributes';

/**
 * Per-builder options. Every effect builder takes exactly one argument: one of
 * these, or the dominant scalar it wraps.
 */
export type {
    BlurOptions,
    DirectionalBlurOptions,
    GrayscaleOptions,
    PixelateOptions,
    BulgeOptions,
    MagnifyOptions,
    BloomOptions,
    VintageOptions,
    ChromaticAberrationOptions,
    InvertOptions,
    ScatterOptions,
    PosterizeOptions,
    MotionBlur,
    MotionBlurOptions,
    MotionBlurAlignment,
    ShaderEffectOptions,
    OutlineOptions,
    VignetteOptions,
    GrainOptions,
    SharpenOptions,
    EdgesOptions,
    ThresholdOptions,
    RadialBlurOptions,
    HalftoneOptions,
    DitherOptions,
    DuotoneOptions,
    CurvesOptions,
    ColorAdjustmentOptions,
    RgbShiftOptions,
    ScanlinesOptions,
    BlockDisplaceOptions,
    BitCrushOptions,
    AsciiOptions,
    StreakOptions,
    GlowOptions,
    OilPaintOptions,
    WaveOptions,
    TwirlOptions,
    ProgressiveBlurOptions,
    KaleidoscopeOptions,
    GlassOptions,
    LutOptions,
} from '../attributes';

/**
 * Per-builder options for the filters that exist only as filters. Everything
 * else on {@link Adjustments} takes the matching effect options above, minus
 * `mode` — a filter is on the fill's own pixels, so there is no backdrop to
 * point it at.
 */
export type {
    BlurFilterOptions,
    GrayscaleFilterOptions,
    AlphaFilterOptions,
    ExposureFilterOptions,
    ColorMatrixFilterOptions,
    CurvesFilterOptions,
    ColorAdjustmentFilterOptions,
    PosterizeTimeFilterOptions,
    VideoEchoFilterOptions,
} from '../attributes';

/** Effect data types, for naming an effect value or building one by hand. */
export type {
    BlurEffect,
    DirectionalBlurEffect,
    GrayscaleEffect,
    PixelateEffect,
    BulgeEffect,
    MagnifyEffect,
    BloomEffect,
    VintageEffect,
    ChromaticAberrationEffect,
    InvertEffect,
    InvertChannel,
    ScatterEffect,
    PosterizeEffect,
    ShaderEffect,
    ShaderUniform,
    ShaderUniformValue,
    OutlineEffect,
    OutlinePosition,
    VignetteEffect,
    GrainEffect,
    SharpenEffect,
    EdgesEffect,
    EdgeKernel,
    ThresholdEffect,
    RadialBlurEffect,
    RadialBlurStyle,
    HalftoneEffect,
    HalftoneShape,
    HalftoneSeparation,
    DitherEffect,
    DitherMatrix,
    DuotoneEffect,
    CurvesEffect,
    ColorAdjustmentEffect,
    RgbShiftEffect,
    ScanlinesEffect,
    BlockDisplaceEffect,
    BitCrushEffect,
    BitCrushPalette,
    AsciiEffect,
    AsciiCharset,
    StreakEffect,
    GlowEffect,
    GlowChannel,
    GlowLoopStyle,
    GlowOriginal,
    GlowTint,
    OilPaintEffect,
    WaveEffect,
    WaveShape,
    TwirlEffect,
    ProgressiveBlurEffect,
    ProgressiveBlurShape,
    KaleidoscopeEffect,
    GlassEffect,
    LutEffect,
} from '../attributes';

export {
    lerpNumber,
} from '../tween';
export type {
    AnimationTarget,
    Steppable,
    TweenStepper,
    LerpFunction,
    TweenOptions,
} from '../tween';

// An animation as a value: a declared duration plus `at(t)`, so a host can ask what it looks like at a time
// instead of running it to one. A component's `commands` return one. One command shape, always: `node.to(a,
// 1)` is a single command, not a builder; sequencing is by timeline placement.
export {
    getCommandMeta,
    isCommand,
    makeCommand,
    commandSequence,
    commandParallel,
    loopCommand,
} from '../tween';
export type { Command, CommandArgs, CommandMeta, CommandOptions } from '../tween';

export {
    linear,
    easeIn,
    easeOut,
    easeInOut
} from '../tween';
export type {
    EasingFunction,
    EaseParams,
    StandardEase
} from '../tween';

export {
    createRef,
    clamp,
    generateList,
    createContext,
    ContextMap,
    Random,
    SeedGenerator,
    // The noise a shader has, with the same answers.
    noise,
    fbm,
    noise3,
    fbm3,
    parseCSV,
    parseData,
    deprecate,
    warnDeprecated,
} from '../util';
export type {
    Reference,
    RefTarget,
    Context,
    DataRecord,
    ParseCSVOptions,
    Deprecation,
} from '../util';

// Pure functions over a scene's node tree, in viewport space (origin at the viewport centre, y-up); a player
// embedding reaches the same through `useMotionPlayer`. They live in `../runtime` but are deep-imported from
// their files, never the runtime barrel.
export { nodeTypeIsA, parentIssue, placementIssues, siblingIssue } from '../document/placement';
export type { PlacementIssue, PlacementOptions } from '../document/placement';

export {
    nodeBox,
    pickNode,
    collectBoxes,
    parentPlanePointAt,
    childFramePointAt,
    childPlanePointAt,
    reparentPlacementAt,
    nodeHandlesAt,
    handleValueAt,
} from '../runtime/node-picking';
export type {
    NodeBox,
    SeenNode,
    ReparentPlacement,
} from '../runtime/node-picking';
export type { LiveEdit, LiveProps } from '../runtime/live-edit';
export type { MaterialMark, MaterialPlace } from '../runtime/material-place';
export type { NodeOutline } from '../runtime/node-outline';
export type {
    TreeState,
} from '../project';

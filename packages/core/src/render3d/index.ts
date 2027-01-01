/** 3D scene description, the same split as 2D one dimension over: a {@link Graphics3D} is what a node draws, a {@link RenderContext3D} what it draws into, a {@link Scene3D} the recorded result a backend replays. Unlike `@/render` (descriptors `@internal`, as nodes build them for the author), this vocabulary is **public**: a `Node3D` takes these descriptors as props and a hand-built `Scene3D` paints 3D through an arbitrary 2D path. Nothing here imports a renderer or holds a DOM handle, so `three` never enters core. */

export { Graphics3D } from "./graphics3d";
export type {
    Graphics3DOp, LineMode3D, ModelAnimation3D,
    MaterialParts3D, MaterialBesideFill3D, MaterialPartsInput3D, MaterialShorthand3D, MeshShorthand3D, PointsShorthand3D,
} from "./graphics3d";
export type { FlatInstances3D, Instances3DInput } from "./copies";
/** @internal */ export { isFlat3D, placesOf3D } from "./copies";
export type { LineShape3D, LineStroke3D, WeightUnit3D } from "./line-stroke";
/** @internal */ export { DRAWABLE_KINDS, resolveMaterialShorthand3D } from "./graphics3d";

export { Scene3D } from "./scene3d";
export type { Scene3DOp } from "./scene3d";

export { RenderContext3D } from "./render-context3d";
export type { Node3DRenderState } from "./render-context3d";

export type {
    GrassOptions3D, ScatterGiven3D, ScatterMask3D, ScatterOp3D, ScatterOptions3D, ScatterRange3D, ScatterStance3D, ScatterThing3D, ScatterWind3D, ScatteredThing3D,
} from "./scatter";
/** @internal */ export { bladeFoot3D, hash3D, isScatterOf3D, MOST_SCATTERED, resolveScatter3D, scatterBounds3D, scatterLevels3D, turned3D } from "./scatter";
/** @internal */ export type { ScatterPlan3D, ScatterStancePlan3D } from "./scatter";
/** @internal */ export { askedSurface, Boxes, framed, nearestOn, spread, steady, surfaceOf, upIn } from "./surface3d";
/** @internal */ export type { AskedSurface, Surface, SurfaceMesh, SurfacePoint } from "./surface3d";

export type { On3D } from "./on3d";
/** @internal */ export type { Meshes3D } from "./on3d";

export { Env, Fog, Geo, Mat, Post, Tex } from "./builders";
export { Lighting, lightingIssue3D, lightingOf } from "./lighting";
export type { LightingData3D, RealisticLighting3D, ShaderLighting3D, StageShaderLighting3D, ToonLighting3D, UnlitLighting3D } from "./lighting";
export type { SurfaceOptions3D } from "./builders";

export { lerpStudio3D, STUDIO_LAYOUT_NAMES, STUDIO_LAYOUTS, STUDIO_PANEL_DEFAULTS, studioData3D, studioPanel3D } from "./studio";
export type { StudioData3D, StudioLayout3D, StudioOptions3D, StudioPanel3D } from "./studio";

export { Buf, Gpu } from "./gpu";
/** @internal */ export { isGpuBufferRef3D, isGpuTextureRef3D, isWrittenPass3D, programKey3D, simKey3D } from "./gpu";
export type {
    GpuBufferRef3D, GpuTextureRef3D, GpuBufferSpec3D, GpuGridSpec3D, GpuGridFormat3D, GpuTopology3D,
    GpuPass3D, GpuKernelPass3D, GpuTexelPass3D, GpuElementPass3D, GpuDrawPass3D, GpuScenePass3D,
    GpuInputs3D, GpuSurface3D, GpuSurfaceSpec3D, GpuProgram3D, GpuProgramOptions3D, GpuSimOptions3D,
} from "./gpu";

/** @internal */ export { simSteps3D, simUniforms3D } from "./sims";
export type { Sim3D, SimTrack3D } from "./sims";
/** @internal */ export { sameSurfaces3D, surfacesOf3D, SURFACE_PLACE } from "./surfaces3d";
/** @internal */ export type { FoundSurface3D, SurfacePiece3D } from "./surfaces3d";

export { WRAP_MAP, WRAP_TILE, wrapNumber, wrapNumberRead } from "./wrapped";
export type { WrappedOptions3D } from "./wrapped";
export type { ShaderInputs3D, ShaderOptions3D, ShaderSource3D, ShaderUniforms3D } from "./shader";

export { isGradientFill3D, resolveFill3D, looksLikeAssetPath } from "./fill3d";
export type { Fill3D, Fill3DOptions, ResolvedFill3D } from "./fill3d";

export type { Segments3D } from "./segments";

export { Solid, solidOf } from "./solid/solid";
/** @internal */ export { plainNames } from "./solid/solid";
/** @internal */ export { SOLID_FACES } from "./solid/shapes";
/** @internal */ export { placedMatrix } from "./solid/bounds";
/** @internal */ export { solidTextOf } from "./solid/outline";
/** @internal */ export { coarseForms } from "./solid/sculpt-fineness";
/** @internal */ export type { PlainSolid3D } from "./solid/solid";
/** @internal */ export type { PlainShape3D } from "./solid/shapes";
/** @internal */ export type { SolidOutlineData } from "./solid/outline";
export type {
    BoxShape3D, SphereShape3D, CylinderShape3D, ConeShape3D, TorusShape3D, TorusKnotShape3D, CapsuleShape3D, PolyhedronShape3D,
    PlaneShape3D, CircleShape3D, RingShape3D, LatheShape3D, TubeShape3D, ExtrudeShape3D, SweepShape3D, LoftShape3D, Bevel3D, Sweep3D,
    SolidArg, SolidAxis, SolidUv, SolidFaces, SolidStepOptions, SolidShapeOptions, SolidOutline, SolidPath, SolidSection, SolidText,
    SolidJoinOptions, SolidMirrorOptions, SolidArrayOptions, SolidRadialOptions, SolidAlongOptions,
    SolidBevelOptions, SolidInsetOptions, SolidShellOptions, SolidifyOptions, SolidSubdivideOptions, SolidBendOptions, SolidTwistOptions,
    SolidTaperOptions, SolidDisplaceOptions, SolidSimplifyOptions, SolidCutawayOptions,
    SolidStepData, SolidRecipe, SolidData3D,
} from "./solid/steps";
export type {
    SculptShape3D, SculptEdit, SculptArg, SculptForm, SculptTube, SculptWork,
    SculptEditOptions, SculptFormOptions, SculptLine, SculptPlace, SculptStampPlace,
} from "./solid/sculpt";

export {
    lerpVector3, lerpEuler3, slerpQuaternion, normalizeQuaternion,
    quaternionFromEuler, resolveVector3, IDENTITY_QUATERNION,
    vector3Ops, euler3Ops, quaternionOps,
} from "./vector3";
export type { Vector3, Vector3Input, Euler3, EulerOrder, Quaternion } from "./vector3";

export { shadowCasts, shadowReceives } from "./transform";
/** @internal */ export { shadowIssue3D } from "./transform";
export { Tone } from "./tone";
/** @internal */ export { TONE_TYPES, toneOf } from "./tone";
export type { CurveTone3D, ShaderTone3D, StageShaderTone3D, ToneData3D, ToneType3D } from "./tone";
/** @internal */ export { environmentData3D } from "./environment";
export type { Environment3D, EnvironmentLook3D, ImageEnvironment3D, ShaderEnvironment3D, StudioEnvironment3D } from "./environment";
export type { Transform3D, Shadow3D, ShadowParts3D, Faces3D, Blend3D } from "./transform";

export { geometryBounds3D } from "./bounds3d";
export type { Box3 } from "./bounds3d";
/** @internal */ export { drawnBox3D, forEachPlaced3D } from "./place3d";
/** @internal */ export { centeredBox3, corners3, transformBox3, unionBox3 } from "./bounds3d";

/** @internal */ export {
    applyMatrix4, compose4, identity4, invert4, lookAtRotation4, multiply4,
    orthographic4, perspective4, rotationOf4, transformMatrix4, translation4,
} from "./matrix4";
/** @internal */ export type { Matrix4, Vector4 } from "./matrix4";

export { evaluateParametric } from "./geometry";
export type {
    Geometry3D, BufferGeometry3D, ParametricGeometry3D,
    ParametricVertex3D, EdgesGeometry3D, WireframeGeometry3D, ModelGeometry3D, GpuGeometry3D,
} from "./geometry";

export { isLitMaterial3D, partMaterial3D, resolveLitMaterial3D } from "./material-lit";
export { isPlain3D, plain3D } from "./material";
/** @internal */ export { toneMapped3D } from "./material-lit";
export type { FillPlacement3D, MaterialIssue3D, MaterialPlacement3D, ResolvedLitMaterial3D } from "./material-lit";
/** @internal */ export { changeMaterial3D, lerpMaterial3D, lerpParts3D, materialKindIssue3D, unknownInMaterial3D } from "./material-lit";
/** @internal */ export { BASIC_FIELDS, GROUP_NAMES, MATERIAL_GROUPS, MOVED_FROM_MESH, MOVED_KINDS, OWN_FIELDS, materialProperties } from "./material-table";
export { LAYER_STATES, MAX_MATERIAL_LAYERS } from "./material-layers";
export { Mask, MASK_FIELDS, MASK_TYPES } from "./masks";
/** @internal */ export { flatMasks, maskScripts3D, writtenMask, type FlatMask3D, type LayerPattern3D, type LayerRegion3D } from "./masks";
export type { FoldMask3D, Mask3D, MaskNoise3D, MaskType3D, NoiseMask3D, PictureMask3D, RegionMask3D, ShaderMask3D, StageShaderMask3D, TopMask3D } from "./masks";
export { checkMaterialLayers3D, lerpMaterialLayers3D } from "./material-lit";
/** @internal */ export { onFolds3D, overSurface3D } from "./material-lit";
export type {
    MaterialLayer3D,
    ResolvedMask3D, ResolvedMaterialLayer3D, CheckedMaterialLayers3D,
} from "./material-layers";
export type {
    Material3D, MaterialCommon3D, MaterialBasics3D, MaterialOptions3D, LitMaterial3D, LayerMaterial3D, Uniform3D, FillSpan3D,
    MaterialMaps3D, Relief3D, Coat3D, Sheen3D, Subsurface3D, Glass3D, Brushed3D, Film3D, Mirror3D,
    NormalMaterial3D, DepthMaterial3D, PointsMaterial3D, LineBasicMaterial3D, LineDashedMaterial3D,
    SpriteMaterial3D, ShadowMaterial3D, SurfaceMaterial3D, VolumeMaterial3D,
} from "./material";

export { isDataTexture3D, isNoiseTexture3D, isSurfaceTexture3D, resolveTexture3D, resolveSurfaceSource, texture3DSource } from "./texture";
export type {
    Texture3D, ImageTexture3D, DataTexture3D, SurfaceTexture3D, NoiseTexture3D, TextureOptions3D,
    SurfaceSource3D, ResolvedSurfaceSource,
    TextureWrap3D, TextureFilter3D, TextureColorSpace3D, TextureProjection3D, NoiseKind3D,
} from "./texture";

export type {
    LightData3D, LightType3D,
    AmbientLight3D, SunLight3D, SkyLight3D, LampLight3D, SpotLight3D, SoftBoxLight3D, ShaderLight3D, ShaderShadow3D, StageShaderLight3D,
} from "./light";
export { kelvin3D, Light } from "./light";
/** @internal */ export { fitLight3D, isParallel3D, LIGHT_DEFAULTS, lightColor3D, lightIssues3D, lightScripts3D, sunPlace3D, wholeLight3D } from "./light";

export { fieldOfView3D, isOrbitCamera3D, lensOf3D, resolveCameraPlacement } from "./camera";
/** @internal */ export { LENS_DEFAULTS, sensorHeight3D } from "./camera";
/** @internal */ export { cameraIssues3D, fitCamera3D } from "./camera";
/** @internal */ export { NO_PASS, TWO_LENSES } from "./leftovers3d";
/** @internal */ export { fogLengths3D } from "./scene-settings";
export type {
    CameraData3D, CameraCommon3D, Lens3D, PerspectiveCameraData3D, OrthographicCameraData3D,
} from "./camera";

export { resolveIndirect3D, resolveShadows3D } from "./scene-settings";
export type {
    Clock3D, FogData3D, EnvironmentData3D, Indirect3D, IndirectSettings3D, ShadowSettings3D, Shadows3D,
    ToneSettings3D, DistanceFog3D, ThickFog3D, VolumeFog3D, PostEffect3D,
} from "./scene-settings";

export type { Look3D } from "./looks";
/** @internal */ export { bareMaterial3D, depthNudge3D, looksOf3D } from "./looks";

/** @internal */ export { readsMotion3D } from "./shader";
/** @internal */ export { forEachProgram3D, forEachTexture3D, isTextureLike } from "./walk";

export { canvas3DResourceKey, canvas3DResourceOf } from "./resources";
export type { Canvas3DResourceKind } from "./resources";

/** Stroke prop and resolved types, resolver, and array lerp. */
export type { Stroke, StrokeProp, StrokeAlign, StrokeCap, StrokeMarker, StrokeEnd, StrokeJoin } from './stroke';
/** @internal */ export type { StrokeResolved } from './stroke';
/** @internal */ export {
    declareStroke, resolveStroke, resolveStrokeAlign, resolveStrokeCap, resolveStrokeEnd, resolveStrokeJoin,
    isStrokeMarker, DEFAULT_CAP_SCALE,
    strokeOps,
} from './stroke';
export type {
    Brush, BrushArt, BrushProp, BrushShape, BrushType, BristleBrushProp, GrainProp, NibBrushProp, PatternBrushProp,
    RoughBrushProp, ScatterBrushProp, ShaderBrushProp, StampBrushProp, StampGrain, StampTip, StretchBrushProp, WashBrushProp,
} from './brush';
export { Brushes } from './brush';
/** @internal */ export type {
    BrushArtResolved, BrushResolved, BristleBrushResolved, GrainResolved, NibBrushResolved, PatternBrushResolved,
    RoughBrushResolved, ScatterBrushResolved, ShaderBrushResolved, StampBrushResolved, StretchBrushResolved, WashBrushResolved,
} from './brush';
/** @internal */ export { brushOps, brushSeed, declareBrush, STAMP_GRAINS, STAMP_TIPS } from './brush';
export type { WidthPreset, WidthProfile, WidthStop } from './profile';
/** @internal */ export type { WidthProfileResolved, WidthStopResolved } from './profile';
/** @internal */ export { profileOps } from './profile';

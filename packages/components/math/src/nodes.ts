import { CurlyBrace } from "./annotate/curly-brace";
import { EmphasisMark } from "./annotate/emphasis-mark";
import { CurveArea } from "./marks/curve-area";
import { PlotPoint } from "./marks/plot-point";
import { RiemannSum } from "./marks/riemann-sum";
import { TangentLine } from "./marks/tangent-line";
import { VectorArrow } from "./marks/vector-arrow";
import { FunctionPlot } from "./plots/function-plot";
import { PointsPlot } from "./plots/points-plot";
import { StreamLines } from "./plots/stream-lines";
import { VectorField } from "./plots/vector-field";
import { Axes2d } from "./systems/axes2d";
import { NumberLine } from "./systems/number-line";
import { PolarPlane } from "./systems/polar-plane";
import { Latex } from "./tex/node";
import { Axes3d } from "./three/axes3d";
import { CurvePlot3d } from "./three/curve-plot3d";
import { PlotPoint3d } from "./three/plot-point3d";
import { SurfacePlot3d } from "./three/surface-plot3d";
import { VectorArrow3d } from "./three/vector-arrow3d";

/** Every node type this package publishes, for `new Engine(platform, { nodes: NODES })`. Listing the values survives `sideEffects: false` bundling. */
// Typed by name, so the declaration names each component rather than spelling out its type through core.
type KitNode =
    | typeof Latex
    | typeof NumberLine
    | typeof Axes2d
    | typeof FunctionPlot
    | typeof PointsPlot
    | typeof PlotPoint
    | typeof VectorArrow
    | typeof CurveArea
    | typeof RiemannSum
    | typeof TangentLine
    | typeof CurlyBrace
    | typeof EmphasisMark
    | typeof Axes3d
    | typeof SurfacePlot3d
    | typeof CurvePlot3d
    | typeof PlotPoint3d
    | typeof VectorArrow3d
    | typeof PolarPlane
    | typeof VectorField
    | typeof StreamLines;

export const NODES: KitNode[] = [
    Latex,
    NumberLine,
    Axes2d,
    FunctionPlot,
    PointsPlot,
    PlotPoint,
    VectorArrow,
    CurveArea,
    RiemannSum,
    TangentLine,
    CurlyBrace,
    EmphasisMark,
    Axes3d,
    SurfacePlot3d,
    CurvePlot3d,
    PlotPoint3d,
    VectorArrow3d,
    PolarPlane,
    VectorField,
    StreamLines,
];

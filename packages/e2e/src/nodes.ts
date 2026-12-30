import { PivotEllipse, PivotPolygon, PivotPolygram, PivotRect, PivotText } from '@/components/cardinal-pivots';
import { PinnedEllipse, PinnedRect } from '@/components/pinned';
import { PanelPlane3D, SpinBoxEllipse, SpinBoxStrokeRect } from '@/components/view3d';
import { LutRect } from '@/components/lut-rect';
import { ThemedRect } from '@/components/themed-rect';
// The kits' own nodes, not local re-implementations: nothing here needs to
// differ from what the packages ship.
import { Code } from '@motionscript/code';
import { BarChart, LineChart, PieChart, RadarChart, RadialChart } from '@motionscript/charts';
import {
    AngleMark, Axes2d, Axes3d, CurlyBrace, CurveArea, CurvePlot3d, DropLines, EmphasisMark, FunctionPlot, Latex, NumberLine,
    NumberPlane, PlotPoint, PlotPoint3d, PointsPlot, PolarPlane, RiemannSum, StreamLines, SurfacePlot3d, TangentLine, TracedPath, VectorArrow,
    VectorArrow3d, VectorField, NetworkGraph, SampleSpace,
} from '@motionscript/math';
import { Path } from '@motionscript/sdk';
import { GaugeV2, RadialMenuV2, RectV2 } from '@/components/component-syntax';
import { Blocks, ModelKit, PanoramaBalls } from '@/components/models3d';
import { DriftingPuff, GpuPieces, NoiseAgrees, OceanWater, ShaderSurfaces } from '@/components/programmable3d';
import { RealOrganic } from '@/components/realism-organic';
import { ManyTrees } from '@/components/many-trees';
import { RealOutdoor } from '@/components/realism-outdoor';
import { RealProduct } from '@/components/realism-product';
import { RealRoom } from '@/components/realism-room';
import { ScatteredBooks, ScatteredLawn, ScatteredRivets, ScatteredRock } from '@/components/scattered';
import { SculptedBoulder, SculptedCat } from '@/components/sculptures';
import { SolidBottle, SolidBuilding, SolidChair, SolidFlask, SolidGear, SolidNamePlate, SolidPhone } from '@/components/solids';
import { WornThings } from '@/components/worn';

/**
 * Node types the scenes name beyond core's own, by document key. Handed to the
 * page's engine (`src/project.ts`) and to the builder that turns a scene's `el`
 * calls into rows (`src/doc`), so the two cannot disagree about a key.
 */
export const NODES: Record<string, unknown> = {
    code: Code,
    lineChart: LineChart,
    barChart: BarChart,
    pieChart: PieChart,
    radarChart: RadarChart,
    radialChart: RadialChart,
    latex: Latex,
    pivotRect: PivotRect,
    pivotEllipse: PivotEllipse,
    pivotPolygon: PivotPolygon,
    pivotPolygram: PivotPolygram,
    pivotText: PivotText,
    pinnedRect: PinnedRect,
    pinnedEllipse: PinnedEllipse,
    panelPlane3d: PanelPlane3D,
    spinBoxEllipse: SpinBoxEllipse,
    spinBoxStrokeRect: SpinBoxStrokeRect,
    lutRect: LutRect,
    panoramaBalls: PanoramaBalls,
    modelKit: ModelKit,
    blocks: Blocks,
    shaderSurfaces: ShaderSurfaces,
    oceanWater: OceanWater,
    gpuPieces: GpuPieces,
    noiseAgrees: NoiseAgrees,
    driftingPuff: DriftingPuff,
    realProduct: RealProduct,
    realRoom: RealRoom,
    manyTrees: ManyTrees,
    realOutdoor: RealOutdoor,
    realOrganic: RealOrganic,
    solidBuilding: SolidBuilding,
    solidBottle: SolidBottle,
    solidChair: SolidChair,
    solidPhone: SolidPhone,
    solidFlask: SolidFlask,
    solidGear: SolidGear,
    sculptedBoulder: SculptedBoulder,
    sculptedCat: SculptedCat,
    scatteredLawn: ScatteredLawn,
    scatteredRock: ScatteredRock,
    scatteredRivets: ScatteredRivets,
    scatteredBooks: ScatteredBooks,
    solidNamePlate: SolidNamePlate,
    wornThings: WornThings,
    themedRect: ThemedRect,
    numberLine: NumberLine,
    axes2d: Axes2d,
    numberPlane: NumberPlane,
    functionPlot: FunctionPlot,
    pointsPlot: PointsPlot,
    plotPoint: PlotPoint,
    vectorArrow: VectorArrow,
    curveArea: CurveArea,
    riemannSum: RiemannSum,
    tangentLine: TangentLine,
    dropLines: DropLines,
    curlyBrace: CurlyBrace,
    angleMark: AngleMark,
    emphasisMark: EmphasisMark,
    axes3d: Axes3d,
    surfacePlot3d: SurfacePlot3d,
    curvePlot3d: CurvePlot3d,
    plotPoint3d: PlotPoint3d,
    vectorArrow3d: VectorArrow3d,
    polarPlane: PolarPlane,
    vectorField: VectorField,
    streamLines: StreamLines,
    tracedPath: TracedPath,
    networkGraph: NetworkGraph,
    sampleSpace: SampleSpace,
    // Core's `path` key builds the unit-box `PathShape`; the path and morph
    // scenes author pixel-space data for the face-value `Path`, which no core
    // key reaches. An e2e-only key keeps their geometry as written.
    facePath: Path,
    // The component syntax's first runtime slice: generated node classes, beside
    // the class-based ones they mirror.
    rectV2: RectV2,
    gaugeV2: GaugeV2,
    radialMenuV2: RadialMenuV2,
};

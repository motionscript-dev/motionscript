import {
    component2d,
    Types,
    type NodeOf,
    type StrokeResolved,
    // Named so the emitted declaration reaches these through the sdk, not core.
    type Color as _Color,
    type Fill as _Fill,
    type FillResolved as _FillResolved,
    type Finish as _Finish,
    type FinishResolved as _FinishResolved,
    type Node2D as _Node2D,
    type Node2DProps as _Node2DProps,
    type NormalizedColor as _NormalizedColor,
    type Shadow as _Shadow,
    type ShadowResolved as _ShadowResolved,
    type Stroke as _Stroke,
} from "@motionscript/sdk";
import type { Matrix2 as _Matrix2 } from "../kit/coords";
import { AXIS_COLOR, GRID_COLOR } from "../kit/furniture";
import type { PlotSource as _PlotSource } from "../kit/source";
import { systemLayout, systemOpenPlane, systemProvides, systemSize } from "../kit/system";
import { AXES, AXES_COMMANDS, AXES_SPEC, planeMap, spills, type AxesValues } from "./axes2d";

const NO_STROKE: StrokeResolved[] = [];

/**
 * An `axes2d` that starts with a grid and square units. Kept so that documents with one still draw.
 * @deprecated Use {@link Axes2d} with a `gridStroke`. Remove in 3.0.0.
 */
export const NumberPlane = component2d({
    key: "numberPlane",
    state: { ...AXES, grid: Types.boolean(true, { animatable: false }) },
    defaults: {
        squareUnits: true,
        stroke: { weight: 2, fill: AXIS_COLOR, align: "center" },
        gridStroke: { weight: 1.5, fill: GRID_COLOR, align: "center" },
        minorStroke: { weight: 1, fill: "#232b38", align: "center" },
        clip: (s) => spills(s),
    },
    load: AXES_SPEC.load,
    commands: AXES_COMMANDS,
    provide: (s) => systemProvides(s),
    measure: (_measurer, s) => systemSize(s),
    layout: (box, s, children) => systemLayout(box, s, children, planeMap),
    plane: (box, s) => systemOpenPlane(box, s, planeMap),
    render: (ctx, s) => AXES_SPEC.draw(ctx, s.grid ? s : ruleless(s)),
});

export type NumberPlane = NodeOf<typeof NumberPlane>;

function ruleless(s: AxesValues): AxesValues {
    return Object.create(s, { gridStroke: { value: NO_STROKE }, minorStroke: { value: NO_STROKE } }) as AxesValues;
}

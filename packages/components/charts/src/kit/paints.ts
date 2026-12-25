import { finishFill, type Fill, type FillResolved, type FinishResolved, type Graphics2D, type Loader, type ShadowResolved, type StrokeResolved, type TextStyle } from "@motionscript/sdk"

/** Paints a chart part holds in entries of its own, which no paint entry loads for it. */
export interface PartPaints {
  readonly fills?: readonly (readonly FillResolved[])[]
  readonly strokes?: readonly (readonly StrokeResolved[])[]
  readonly shadows?: readonly (readonly ShadowResolved[])[]
}

/** `shape` painted with `fill`, its flat colours laid on in the chart's `finish`. The finish isn't told the shape's outline: one that wanders in from an edge would misstate a value. */
export function filled(shape: Graphics2D, fill: Fill, finish: FinishResolved | null | undefined): Graphics2D {
  return shape.fill(finish ? (finishFill(fill as FillResolved[], finish) as FillResolved[]) : fill)
}

/**
 * {@link filled} for a mark read by its extent (a bar, a slice, a ring): outlined in the finish's ink too, unless it has a
 * `stroke` of its own. A finish leaves the lit side of a mark bare, and its end couldn't be read off it. The line is drawn inside, so the mark keeps its size.
 */
export function marked(shape: Graphics2D, fill: Fill, finish: FinishResolved | null | undefined, stroke: readonly StrokeResolved[] = []): Graphics2D {
  filled(shape, fill, finish)
  if (stroke.length > 0) return shape.stroke(stroke as StrokeResolved[])
  return finish && finish.outline > 0 ? shape.stroke({ weight: finish.outline, fill: { type: "solid", color: finish.ink }, align: "inside", join: "round" }) : shape
}

/** How a figure is printed on a finished mark: in ink with paper cleared round it, since part of the mark is bare and black or white would be lost on one half. */
export function figureOn(finish: FinishResolved, fontSize: number): Pick<TextStyle, "fill" | "shadow"> {
  const cleared = { blur: fontSize * 0.2, fill: { type: "solid" as const, color: finish.paper } }
  return { fill: { type: "solid", color: finish.ink }, shadow: Array.from({ length: 6 }, () => cleared) }
}

/** Declare `paints` from a component's `load`. */
export function loadPaints(loader: Loader, paints: PartPaints): void {
  for (const fill of paints.fills ?? []) loader.fill(fill)
  for (const strokes of paints.strokes ?? []) for (const stroke of strokes) loader.fill(stroke.fill)
  for (const shadows of paints.shadows ?? []) for (const shadow of shadows) loader.fill(shadow.fill)
}

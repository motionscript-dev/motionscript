import type { CanvasRenderContext2D } from "@/render/canvas-render-context2d";
import type { MeasureContext2D } from "@/render/measure-context";
import type { StateEvaluator } from "./state-evaluator";
import { subframeSamples } from "./subframes";

/** What a frame is drawn as samples with. */
export interface SampledFrame {
    evaluator: StateEvaluator;
    context: CanvasRenderContext2D;
    measurer: MeasureContext2D;
    frame: number;
    count: number;
    /** Logical px per output pixel, what a sample's shift is a fraction of. */
    pixel: number;
    draw: () => void;
}

/**
 * The passes a frame is averaged from, one per sample, after `context.beginSamples`: each is run, as often as it takes
 * to be whole, before the next is asked for. Each draws every scene at its point through that scene's shutter, and each
 * node with another `motionBlur` at its point through its own. Left before the last, the frame is dropped. The
 * evaluator stays at the last sample's time.
 */
export function* samplePasses({ evaluator, context, measurer, frame, count, pixel, draw }: SampledFrame): Generator<() => void, void> {
    const classes = evaluator.shutterClasses();
    let whole = false;
    try {
        for (const [index, { shutter, jitterX, jitterY, ...sample }] of subframeSamples(count).entries()) {
            context.setSample({ index, count, jitterX: jitterX * pixel, jitterY: jitterY * pixel, ...sample });
            // Captures and the scene together, so a pass that is run again draws all of them again.
            yield () => {
                for (const c of classes) {
                    evaluator.stateThrough(frame, shutter, c.shutter);
                    evaluator.layout(measurer);
                    context.captureNodes(c.nodeIds, () => evaluator.render(context));
                }
                evaluator.stateThrough(frame, shutter);
                evaluator.layout(measurer);
                context.execute(draw);
            };
            context.addSample();
        }
        whole = true;
    } finally {
        context.setSample(null);
        if (whole) context.endSamples();
        else context.dropSamples();
    }
}

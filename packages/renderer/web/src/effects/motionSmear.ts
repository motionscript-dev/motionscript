import type { Smear } from "../adapter/motion";
import { exponential, type Matrix, scaled } from "../matrix3.ts";
import { definePort } from "./_pack.ts";

/** Places along the way at which the smear's extent is measured. */
const MARKS = 5;

/** The fast motion blur's pass: made by the renderer itself (`adapter/motion.ts`), never written in a scene. */
export default definePort<Smear, { step: Matrix; start: Matrix; back: number[] }>({
    type: "motionSmear",
    surface: "filter",
    params: {
        step: { type: { array: 3, of: "vec3f" }, value: (_e, c) => c.step },
        start: { type: { array: 3, of: "vec3f" }, value: (_e, c) => c.start },
        taps: { type: "f32", value: (e) => e.taps },
        // Where the renderer finds how far it reaches: from a point of the input to where it shows.
        back: { type: { array: 15, of: "vec3f" }, value: (_e, c) => c.back },
    },
    prepare(e) {
        const each = (e.to - e.from) / e.taps;
        return {
            step: exponential(scaled(e.field, each)),
            start: exponential(scaled(e.field, e.from + each / 2)),
            back: Array.from({ length: MARKS }, (_, i) => exponential(scaled(e.field, -(e.from + ((e.to - e.from) * i) / (MARKS - 1))))).flat(),
        };
    },
    extras: () => ({ travels: true }),
    cases: () => [],
});

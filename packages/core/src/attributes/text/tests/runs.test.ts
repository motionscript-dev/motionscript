import { describe, expect, it } from "vitest";

import { shadowOps } from "@/attributes/shape/shadow/shadow";
import { mixRuns } from "../runs";
import type { ResolvedTextRun } from "../types";

describe("mixRuns", () => {
    it("blends each piece field by field, a field one side leaves unset from the node's own", () => {
        const from: ResolvedTextRun[] = [{ start: 0, end: 2, fontWeight: 700 }];
        const to: ResolvedTextRun[] = [...from, { start: 1, end: 3, fontWeight: 300 }];
        expect(mixRuns(from, to, { fontWeight: 400 }, 0.5)).toEqual([
            { start: 0, end: 1, fontWeight: 700 },
            { start: 1, end: 2, fontWeight: 500 },
            { start: 2, end: 3, fontWeight: 350 },
        ]);
    });

    it("steps a family at the midpoint and starts and ends on the lists as written", () => {
        const to: ResolvedTextRun[] = [{ start: 0, end: 1, fontFamily: "Lora" }];
        expect(mixRuns([], to, { fontFamily: "Inter" }, 0.4)).toEqual([{ start: 0, end: 1, fontFamily: "Inter" }]);
        expect(mixRuns([], to, { fontFamily: "Inter" }, 0.6)).toEqual([{ start: 0, end: 1, fontFamily: "Lora" }]);
        expect(mixRuns([], to, {}, 0)).toEqual([]);
        expect(mixRuns([], to, {}, 1)).toEqual(to);
    });

    it("grows a shadow from none", () => {
        const drop = shadowOps.resolve({ fill: "#000000", blur: 8 } as never);
        const [mid] = mixRuns([], [{ start: 0, end: 1, shadow: drop }], {}, 0.5);
        expect(mid.shadow).toHaveLength(1);
        expect(mid.shadow![0].blur).toBeCloseTo(4);
    });
});

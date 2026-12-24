import { describe, expect, it } from "vitest";
import { Solid } from "@motionscript/core";
import { buildSolid, measureUvs } from "../index.js";

/** The share of a solid's area whose tiles are drawn more than a quarter off the size asked for, or leaning. */
function amiss(solid: Solid): number {
    const { positions, normals, uvs, indices } = buildSolid(JSON.stringify(solid.faced().recipe));
    const lay = measureUvs(positions, normals, uvs, indices);
    let all = 0, off = 0;
    for (let k = 0; k < indices.length; k += 3) {
        const [a, b, c] = [indices[k]!, indices[k + 1]!, indices[k + 2]!];
        const along = (i: number) => [0, 1, 2].map((q) => positions[i * 3 + q]! - positions[a * 3 + q]!);
        const laid = (i: number) => [0, 1].map((q) => uvs[i * 2 + q]! * lay[i * 4 + q]! - uvs[a * 2 + q]! * lay[a * 4 + q]!);
        const [p, q, [u1, v1], [u2, v2]] = [along(b), along(c), laid(b) as [number, number], laid(c) as [number, number]];
        const area = Math.hypot(p[1]! * q[2]! - p[2]! * q[1]!, p[2]! * q[0]! - p[0]! * q[2]!, p[0]! * q[1]! - p[1]! * q[0]!);
        const det = u1 * v2 - u2 * v1;
        const du = p.map((v, i) => (v * v2 - q[i]! * v1) / det), dv = p.map((v, i) => (q[i]! * u1 - v * u2) / det);
        const [lu, lv] = [Math.hypot(...du), Math.hypot(...dv)];
        const lean = Math.abs(du.reduce((s, v, i) => s + v * dv[i]!, 0) / lu / lv);
        all += area;
        if (!(lu > 0.8 && lu < 1.25 && lv > 0.8 && lv < 1.25 && lean < 0.3)) off += area;
    }
    return off / all;
}

describe("pictures laid by the size of a tile on what the modeler builds", () => {
    const tooth = Solid.box({ width: 0.3, height: 0.3, depth: 0.4, position: [1.05, 0, 0] });
    const wall = Solid.box({ width: 3, height: 2, depth: 0.3 }).subtract(Solid.cylinder({ radius: 0.5, height: 2, rotation: [90, 0, 0] }));
    const flanged = Solid.box({ width: 2, height: 0.2, depth: 2 }).union(Solid.cylinder({ radius: 0.5, height: 1.5, position: [0, 0.6, 0] }));
    const solids: Record<string, Solid> = {
        "a cut wall": wall,
        "a cut and beveled wall": wall.bevel(0.05),
        "a beveled gear": Solid.cylinder({ radius: 1, height: 0.4, segments: 48 }).union(tooth.radial(9)).bevel(0.03),
        "a joined and beveled flange": flanged.bevel(0.04),
        "a mirrored wall": wall.mirror({ axis: "x" }).bevel(0.05),
        "a placed wall": wall.bevel(0.05).rotate([20, 40, 0]).move([1, 2, 3]),
    };
    it.each(Object.entries(solids))("%s", (_, solid) => {
        expect(amiss(solid)).toBeLessThan(0.03);
    });
});

// The sweep of an oval tip held at an angle. Moving along `t`, the tip's edge
// touches the swept outline where the oval's own normal is square to `t`, so the
// two edges run through those points, and whole ovals stand where the direction
// jumps: the ends, the corners and bends tighter than the tip.

import type { NibBrushResolved } from "@motionscript/core";
import type { PathData } from "../../doc";
import { arcSteps, Outline, type Rib, smoothRuns } from "./outline";
import type { Spine, SpinePoint } from "./spine";

/** The farthest an edge may jump between two ribs, device px, before the turn is cut finer. */
const JUMP = 1.5;

export function nibOutline(spines: readonly Spine[], nib: NibBrushResolved, scale: number): PathData {
    const out = new Outline();
    const angle = (nib.angle * Math.PI) / 180;
    const ux = Math.cos(angle), uy = -Math.sin(angle);

    const reach = (p: SpinePoint): [number, number] => {
        const a = (p.left + p.right) / 2, b = a * nib.ratio;
        const along = a * (p.ty * ux - p.tx * uy), across = b * (-p.ty * uy - p.tx * ux);
        const n = Math.hypot(along, across);
        if (n < 1e-9) return [0, 0];
        const u = (a * along) / n, v = (b * across) / n;
        return [u * ux - v * uy, u * uy + v * ux];
    };
    const rib = (p: SpinePoint): Rib => {
        const [x, y] = reach(p);
        return { lx: p.x + x, ly: p.y + y, rx: p.x - x, ry: p.y - y };
    };
    const oval = (p: SpinePoint) => {
        const a = (p.left + p.right) / 2, b = a * nib.ratio;
        if (!(a > 1e-4)) return;
        const n = Math.max(16, arcSteps(2 * Math.PI, a, scale)), pts: number[] = [];
        for (let i = 0; i < n; i++) {
            const t = (2 * Math.PI * i) / n, u = Math.cos(t) * a, v = Math.sin(t) * b;
            pts.push(p.x + u * ux - v * uy, p.y + u * uy + v * ux);
        }
        out.polygon(pts);
    };
    /** The run with more points where the tip's reach swings from one end of the oval to the other. */
    const refined = (run: SpinePoint[]): SpinePoint[] => {
        const pts: SpinePoint[] = [];
        run.forEach((z, i) => {
            const a = run[i - 1];
            if (a) {
                const [ax, ay] = reach(a), [zx, zy] = reach(z);
                const n = Math.min(24, Math.ceil((Math.hypot(zx - ax, zy - ay) * scale) / JUMP));
                const turn = Math.atan2(a.tx * z.ty - a.ty * z.tx, a.tx * z.tx + a.ty * z.ty), from = Math.atan2(a.ty, a.tx);
                for (let k = 1; k < n; k++) {
                    const t = k / n, mix = (p: number, q: number) => p + (q - p) * t;
                    pts.push({
                        ...z, x: mix(a.x, z.x), y: mix(a.y, z.y), d: mix(a.d, z.d), left: mix(a.left, z.left), right: mix(a.right, z.right),
                        tx: Math.cos(from + turn * t), ty: Math.sin(from + turn * t),
                    });
                }
            }
            pts.push(z);
        });
        return pts;
    };

    for (const spine of spines) {
        const runs = smoothRuns(spine.points);
        for (const run of runs) {
            const pts = refined(run);
            out.strip(pts.map(rib), (i) => oval(pts[i]));
            oval(run[0]);
        }
        if (!spine.closed) oval(spine.points[spine.points.length - 1]);
    }
    return out.build();
}

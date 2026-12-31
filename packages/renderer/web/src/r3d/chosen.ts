import type { Scene3D } from "@motionscript/core";

/** Which draws of a scene are of the nodes `names` calls by `key` or `id`, or of one inside those, and the names nothing has. `scattered`: how many draws each scatter became. */
export function drawsIn(ops: ReturnType<Scene3D["ops"]>, names: readonly string[], scattered: readonly number[]): { draws: number[]; missing: string[] } {
    const wanted = new Set(names), missing = new Set(names);
    const draws: number[] = [], open = [false];
    let at = 0, nth = 0;
    for (const op of ops) {
        if (op.kind === "push") {
            const own = [op.transform?.key, op.transform?.name].filter((name) => name !== undefined && wanted.has(name));
            for (const name of own) missing.delete(name!);
            open.push(open[open.length - 1] || own.length > 0);
        } else if (op.kind === "pop") {
            if (open.length > 1) open.pop();
        }
        const count = op.kind === "scatter" ? scattered[nth++] : 1;
        if (open[open.length - 1]) for (let i = 0; i < count; i++) draws.push(at + i);
        at += count;
    }
    return { draws, missing: [...missing] };
}

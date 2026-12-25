import type { StagePicture3D } from "../stage3d/stage";
import type { Lens } from "./lens";
import { normalsOf, type Mesh } from "./mesh";
import { sightOf } from "./raster";

/** Of each vertex: 2 measured, 1 shown by a photo, 0 by none. */
export type Source = Uint8Array;

const CLAY = [214, 211, 204], COLOURS = [[232, 120, 170], [230, 180, 90], [120, 190, 130]], GROUND = [58, 58, 63];

/** The form in clay as a camera sees it, lit from the upper left, or in colours by where it comes from. */
export function drawnForm(mesh: Mesh, lens: Lens, source?: Source): StagePicture3D {
    const { width, height, face } = sightOf(mesh, lens), normal = normalsOf(mesh), data = new Uint8Array(width * height * 4), from = [0, 1, 2].map((c) => -0.5 * lens.right[c] + 0.62 * lens.up[c] - 0.6 * lens.forward[c]);
    for (let i = 0; i < face.length; i++) {
        const t = face[i] * 3;
        let colour = GROUND, light = 1;
        if (t >= 0) {
            const n = [0, 1, 2].map((c) => normal[mesh.index[t] * 3 + c] + normal[mesh.index[t + 1] * 3 + c] + normal[mesh.index[t + 2] * 3 + c]), l = Math.hypot(...n) || 1;
            light = 0.28 + 0.78 * Math.max(0, (n[0] * from[0] + n[1] * from[1] + n[2] * from[2]) / l);
            colour = source ? COLOURS[source[mesh.index[t]]] : CLAY;
        }
        for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.min(255, colour[c] * Math.min(1.05, light));
        data[i * 4 + 3] = 255;
    }
    return { width, height, data };
}

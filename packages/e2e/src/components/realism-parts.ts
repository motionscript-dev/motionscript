import { Geo, Solid, Mat, type Graphics3D } from '@motionscript/sdk';

/** A repeatable 0–1 sequence, so a scattered detail is the same on every render. */
export function random(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
    };
}

/** A lathe profile from `[radius, height]` pairs, bottom to top on the outside. */
export function profile(...points: [number, number][]) {
    return points.map(([x, y]) => ({ x, y, z: 0 }));
}

/** {@link profile} with a curve run through its points, for a turned shape whose outline has no corners. */
export function curvedProfile(...points: [number, number][]) {
    const at = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))]!;
    const out: [number, number][] = [];
    for (let i = 0; i < points.length - 1; i++) {
        const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
        for (let step = 0; step < 8; step++) {
            const t = step / 8;
            const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - 3 * c[k] + d[k] - a[k]) * t * t * t);
            out.push([Math.max(0, spline(0)), spline(1)]);
        }
    }
    out.push(at(points.length - 1));
    return profile(...out);
}

/** A flat-shaded mesh from triangles wound counter-clockwise as seen from outside. */
export function facets(triangles: [number, number, number][]) {
    return Geo.buffer({ position: new Float32Array(triangles.flat()), computeNormals: true, staticData: true });
}

/** A round bar from one point to another. */
export function rod(g3: Graphics3D, a: [number, number, number], b: [number, number, number], radius: number, material: ReturnType<typeof Mat.standard>) {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    const length = Math.hypot(...d);
    const tilt = Math.acos(Math.max(-1, Math.min(1, d[1] / length))) * (180 / Math.PI);
    const turn = Math.atan2(d[0], d[2]) * (180 / Math.PI);
    g3.mesh(Solid.cylinder({ radius, height: length, segments: [20, 1] }), material, {
        position: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
        rotation: { x: tilt, y: turn, z: 0, order: 'YXZ' },
    });
}

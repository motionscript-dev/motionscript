import type { BufferGeometry3D } from "./geometry";

/**
 * A sphere with its own radius on each axis, evaluated into vertex buffers. The renderer's sphere is round, so
 * an uneven one is built here with the same grid, winding, poles and uv layout as the renderer's (three's
 * `SphereGeometry`), so a texture sits on it the same way and switching between the two never jumps. The
 * normal is the surface gradient `(x/rx², y/ry², z/rz²)`, not the position, or a squashed sphere lights as
 * if it were still round.
 */
export interface EllipsoidOptions {
    radius: readonly [number, number, number];
    /** `[longitude, latitude]`. */
    segments: readonly [number, number];
    /** Longitude start and extent, in **degrees**. */
    startAngle: number;
    sweep: number;
    /** Latitude start (from the north pole) and extent, in **degrees**. */
    startLatitude: number;
    latitudeSweep: number;
}

const DEG = Math.PI / 180;

export function evaluateEllipsoid(options: EllipsoidOptions): BufferGeometry3D {
    const [rx, ry, rz] = options.radius;
    const ws = Math.max(3, Math.floor(options.segments[0]));
    const hs = Math.max(2, Math.floor(options.segments[1]));
    const phiStart = options.startAngle * DEG;
    const phiLength = options.sweep * DEG;
    const thetaStart = options.startLatitude * DEG;
    const thetaEnd = Math.min(thetaStart + options.latitudeSweep * DEG, Math.PI);
    const thetaLength = thetaEnd - thetaStart;

    const position: number[] = [];
    const normal: number[] = [];
    const uv: number[] = [];
    const index: number[] = [];
    const over = (n: number, r: number) => (r === 0 ? 0 : n / r);

    for (let iy = 0; iy <= hs; iy++) {
        const v = iy / hs;
        const uOffset = iy === 0 && thetaStart === 0 ? 0.5 / ws : iy === hs && thetaEnd === Math.PI ? -0.5 / ws : 0;
        const theta = thetaStart + v * thetaLength;
        for (let ix = 0; ix <= ws; ix++) {
            const u = ix / ws;
            const phi = phiStart + u * phiLength;
            const x = -Math.cos(phi) * Math.sin(theta);
            const y = Math.cos(theta);
            const z = Math.sin(phi) * Math.sin(theta);
            position.push(rx * x, ry * y, rz * z);
            const nx = over(x, rx);
            const ny = over(y, ry);
            const nz = over(z, rz);
            const length = Math.hypot(nx, ny, nz) || 1;
            normal.push(nx / length, ny / length, nz / length);
            uv.push(u + uOffset, 1 - v);
        }
    }

    const row = ws + 1;
    for (let iy = 0; iy < hs; iy++) {
        for (let ix = 0; ix < ws; ix++) {
            const a = iy * row + ix + 1;
            const b = iy * row + ix;
            const c = (iy + 1) * row + ix;
            const d = (iy + 1) * row + ix + 1;
            if (iy !== 0 || thetaStart > 0) index.push(a, b, d);
            if (iy !== hs - 1 || thetaEnd < Math.PI) index.push(b, c, d);
        }
    }

    return {
        type: "buffer",
        position: new Float32Array(position),
        normal: new Float32Array(normal),
        uv: new Float32Array(uv),
        index: new Uint32Array(index),
    };
}

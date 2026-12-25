/** Every pixel whose middle lies in the triangle, with how much of the second and third corner is in it. */
export function eachPixel(
    ax: number, ay: number, bx: number, by: number, cx: number, cy: number, left: number, top: number, right: number, bottom: number,
    hit: (x: number, y: number, b: number, c: number) => void,
): void {
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (area === 0 || area !== area) return;
    const x0 = Math.max(left, Math.ceil(Math.min(ax, bx, cx) - 0.5)), x1 = Math.min(right - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
    const y0 = Math.max(top, Math.ceil(Math.min(ay, by, cy) - 0.5)), y1 = Math.min(bottom - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
    if (x1 < x0 || y1 < y0) return;
    const over = 1 / area, bdx = (cy - ay) * over, bdy = -(cx - ax) * over, cdx = -(by - ay) * over, cdy = (bx - ax) * over;
    for (let y = y0; y <= y1; y++) {
        const py = y + 0.5 - ay;
        let b = (x0 + 0.5 - ax) * bdx + py * bdy, c = (x0 + 0.5 - ax) * cdx + py * cdy;
        for (let x = x0; x <= x1; x++, b += bdx, c += cdx) {
            if (b >= -1e-6 && c >= -1e-6 && b + c <= 1.000001) hit(x, y, b, c);
        }
    }
}

/** Of a triangle, twice as long as it is large. */
export function faceNormal(p: ArrayLike<number>, a: number, b: number, c: number): [number, number, number] {
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

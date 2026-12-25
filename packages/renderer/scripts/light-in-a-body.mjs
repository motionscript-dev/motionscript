// What light inside a body looks like, walked step by step: what `mesh/subsurface.wgsl` is held against.
//
//     node scripts/light-in-a-body.mjs [ball|wall|nose|candle|slab ...] [--walks 20000] [--json]
//
// From a point of the surface a path goes in, is scattered every way alike, loses a little at each step and comes out
// somewhere. What it brings back is the sun's light on a matt surface there, if the sun sees that place. A flat surface sends
// back `fill`, and light falls off by `radius` in the depth. Lengths are in mm, the sun is worth 1, and each row is what a
// place sends out as red, green and blue, beside plaster of the same fill in the same light.
const args = process.argv.slice(2);
const walks = args.includes('--walks') ? Number(args.splice(args.indexOf('--walks'), 2)[1]) : 20000;
const json = args.includes('--json') && args.splice(args.indexOf('--json'), 1).length > 0;

const { hypot, sqrt, max, min, abs, PI, sin, cos } = Math;
const linear = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
const material = (fill, color, radius) => { const c = linear(color), most = max(...c); return { fill: linear(fill), reach: c.map((v) => (v / most) * radius) }; };
export const MATERIALS = {
    marble: material('#e9e4da', '#fff0dc', 20), skin: material('#e0b196', '#ff7a55', 8), wax: material('#f3e7c9', '#ffeed2', 30),
};

let seed = 1;
const random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// Distances to things, below 0 inside.
const ball = (r) => (x, y, z) => hypot(x, y, z) - r;
const box = (c, h) => (x, y, z) => { const a = abs(x - c[0]) - h[0], b = abs(y - c[1]) - h[1], d = abs(z - c[2]) - h[2]; return hypot(max(a, 0), max(b, 0), max(d, 0)) + min(max(a, b, d), 0); };
const cylinder = (r, h) => (x, y, z) => { const a = hypot(x, z) - r, b = abs(y) - h; return hypot(max(a, 0), max(b, 0)) + min(max(a, b), 0); };
// Never more than the real distance.
const ellipsoid = (c, r) => (x, y, z) => { const u = (x - c[0]) / r[0], v = (y - c[1]) / r[1], w = (z - c[2]) / r[2], k = hypot(u, v, w); return (k - 1) * min(...r); };
const either = (...of) => (x, y, z) => min(...of.map((f) => f(x, y, z)));

const facing = (f, p) => { const e = 1e-3, n = [0, 1, 2].map((i) => { const a = [...p], b = [...p]; a[i] += e; b[i] -= e; return f(...a) - f(...b); }); const l = hypot(...n) || 1; return n.map((v) => v / l); };
/** Whether the sun sees `p`, a hair off the surface. */
const sunlit = (f, p, n, sun) => {
    let t = 0.05; const o = p.map((v, i) => v + n[i] * 0.02);
    for (let i = 0; i < 400 && t < 600; i++) { const d = f(o[0] + sun[0] * t, o[1] + sun[1] * t, o[2] + sun[2] * t); if (d < 1e-3) return false; t += max(d, 0.01); }
    return true;
};

/** What `p` of `body` sends back of the sun, with `others` in its way: one colour. */
export function sent({ body, others, sun }, p, fill, reach, n = walks) {
    const all = others ? either(body, others) : body;
    // How much is lost at a step for a flat surface to send back `fill` (van de Hulst), and how long steps are for light to fall off by `reach`.
    let lo = 0, hi = 1;
    for (let i = 0; i < 40; i++) { const s = (lo + hi) / 2; if (((1 - s) * (1 - 0.139 * s)) / (1 + 1.17 * s) > fill) lo = s; else hi = s; }
    const keeps = 1 - lo * lo, step = reach * lo * sqrt(3);
    const normal = facing(body, p);
    let sum = 0;
    for (let k = 0; k < n; k++) {
        let at = p.map((v, i) => v - normal[i] * 0.02), w = 1;
        let d; { const z = 2 * random() - 1, a = 2 * PI * random(), s = sqrt(1 - z * z); d = [s * cos(a) - normal[0], s * sin(a) - normal[1], z - normal[2]]; const l = hypot(...d) || 1; d = d.map((v) => v / l); }
        for (let i = 0; i < 4000; i++) {
            let left = -Math.log(1 - random()) * step, out = false;
            while (left > 0) {
                const room = -body(...at);
                if (room <= 1e-3) { out = true; break; }
                const go = min(left, max(room, 1e-3));
                at = [at[0] + d[0] * go, at[1] + d[1] * go, at[2] + d[2] * go]; left -= go;
            }
            if (out || body(...at) > 0) {
                const m = facing(body, at), x = m[0] * sun[0] + m[1] * sun[1] + m[2] * sun[2];
                if (x > 0 && sunlit(all, at, m, sun)) sum += w * x;
                break;
            }
            w *= keeps;
            if (w < 0.02) { if (random() > 0.25) break; w *= 4; }
            const z = 2 * random() - 1, a = 2 * PI * random(), s = sqrt(1 - z * z); d = [s * cos(a), s * sin(a), z];
        }
    }
    return sum / n;
}

const round = (r, deg, y = 0) => { const k = sqrt(r * r - y * y); return [k * cos((deg * PI) / 180), y, k * sin((deg * PI) / 180)]; };
const DEGREES = [0, 45, 60, 70, 80, 85, 90, 95, 100, 110, 120, 135, 180];
export const CASES = {
    // Degrees from the sun.
    ball: { of: ['marble', 'skin'], scene: { body: ball(50), sun: [1, 0, 0] }, at: DEGREES.map((a) => [`${a}°`, round(50, a)]) },
    // A wall 2 mm off that covers the upper half; 20 mm above its edge.
    wall: { of: ['marble', 'skin'], scene: { body: ball(50), others: box([55, 100, 0], [3, 100, 150]), sun: [1, 0, 0] }, at: DEGREES.map((a) => [`${a}°`, round(50, a, 20)]) },
    // A nose on a plate, the sun from the side, 30° up: along the plate through its shadow, and over the far side of the nose.
    nose: { of: ['marble', 'skin'], scene: { body: either(box([0, 0, -50], [150, 150, 50]), ellipsoid([0, 0, 0], [9, 20, 18])), sun: [cos(PI / 6), 0, 0.5] },
        at: [...[-10, -12, -16, -20, -26, -32, -36, -40, -50].map((x) => [`plate ${x}`, [x, 0, 0]]), ...[150, 135, 120, 110, 100, 90].map((a) => [`nose ${a}°`, [9 * cos((a * PI) / 180), 0, 18 * sin((a * PI) / 180)]])] },
    // A candle 70 mm wide behind a board that ends at its middle: up its far side.
    candle: { of: ['wax'], scene: { body: cylinder(35, 50), others: box([40, -100, 0], [4, 100, 150]), sun: [1, 0, 0] }, at: [-40, -20, -10, 0, 10, 20, 40].map((y) => [`y ${y}`, [-35, y, 0]]) },
    // Plates as thick as so many times the radius, lit from behind.
    slab: { of: ['marble', 'skin', 'wax'], slab: [0.25, 0.5, 1, 2, 3] },
};

if (process.argv[1] === import.meta.filename) {
    const found = {};
    for (const name of args.length > 0 ? args : Object.keys(CASES)) for (const of of CASES[name].of) {
        const { fill, reach } = MATERIALS[of], c = CASES[name], rows = [];
        const places = c.slab ? c.slab.map((k) => { const t = k * max(...reach); return [`${k}`, [-t / 2, 0, 0], { body: box([0, 0, 0], [t / 2, 1000, 1000]), sun: [1, 0, 0] }]; }) : c.at;
        const started = Date.now();
        for (const [label, p, scene = c.scene] of places) {
            const n = facing(scene.body, p), x = max(n[0] * scene.sun[0] + n[1] * scene.sun[1] + n[2] * scene.sun[2], 0);
            const lit = x > 0 && sunlit(scene.others ? either(scene.body, scene.others) : scene.body, p, n, scene.sun) ? x : 0;
            rows.push([label, fill.map((a, i) => sent(scene, p, a, reach[i])), fill.map((a) => a * lit)]);
        }
        found[`${name} ${of}`] = rows;
        if (json) continue;
        console.log(`\n${name}, ${of} (${((Date.now() - started) / 1000).toFixed(0)} s)`);
        const f = (v) => v.map((x) => x.toFixed(3)).join(' ');
        for (const [label, a, b] of rows) console.log(label.padEnd(10), f(a), '| plaster', f(b), '| red to blue against the fill', a[2] > 0.002 ? ((a[0] / a[2]) / (fill[0] / fill[2])).toFixed(2) : '-');
    }
    if (json) console.log(JSON.stringify(found));
}

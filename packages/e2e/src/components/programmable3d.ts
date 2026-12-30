import { component3d, Env, fbm, fbm3, Fog, Geo, Gpu, Graphics3D, Mat, noise, noise3, Tex, Types } from '@motionscript/sdk';
import { OCEAN, SKY } from './ocean';

/** Surfaces: one lit, one that displaces and casts its own shadow, one with its own light. */
export const ShaderSurfaces = component3d({
    key: 'shaderSurfaces',
    state: { amount: Types.number(0) },
    render: (ctx, s) => ctx.draw(new Graphics3D()
        .sphere({
            radius: 0.8, segments: 48, position: [-2, 0.2, 0],
            material: Mat.shader(`struct Params { amount: f32 }
fn surface(in: SurfaceIn) -> Surface {
    var s = new_surface(in);
    let band = smoothstep(-0.1, 0.1, sin(in.local.y * 8.0 + u.amount * 6.0));
    s.color = mix(vec3f(0.8, 0.2, 0.1), vec3f(0.1, 0.3, 0.7), band);
    s.roughness = mix(0.2, 0.9, band);
    return s;
}`, { uniforms: { amount: s.amount } }),
        })
        .plane({
            width: 1.8, height: 1.8, segments: 48, position: [0, 0.3, 0], rotation: [-65, 0, 0],
            material: Mat.shader(`fn vertex(in: VertexIn) -> Vertex { var v = new_vertex(in); v.position.z += sin(in.position.x * 4.0 + in.time * 3.0) * 0.2; return v; }
fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = palette(in.uv.x, vec3f(0.5), vec3f(0.4), vec3f(1.0), vec3f(0.0, 0.33, 0.67)); return s; }`, { faces: 'both', reach: 0.2 }),
        })
        .sphere({
            radius: 0.8, segments: 48, position: [2, 0.2, 0],
            material: Mat.shader('fn shade(in: SurfaceIn) -> vec4f { let l = main_light(in); return vec4f(vec3f(1.0, 0.45, 0.15) * max(dot(in.normal, l.direction), 0.0) * l.shadow + fresnel(dot(in.normal, in.view), 0.02) * vec3f(0.2, 0.5, 1.0), 1.0); }'),
        })
        .plane({ width: 12, height: 8, rotation: [-90, 0, 0], position: [0, -0.8, 0], fill: '#c8c2b5', roughness: 0.9 })),
});

/** An ocean: a sky, the scene behind and its depth, a mirror, and waves that move its vertices. */
export const OceanWater = component3d({
    key: 'oceanWater',
    state: { deep: Types.color('#06364a'), shallow: Types.color('#3fa7a0'), height: Types.number(0.25), choppy: Types.number(0.6) },
    render: (ctx, s) => {
        ctx.environment(Env.shader(SKY, { uniforms: { sun: [0.5, 0.35, -0.8], haze: [0.8, 0.8, 0.78] }, background: true }));
        ctx.draw(new Graphics3D()
            .plane({ width: 200, height: 200, segments: 200, rotation: [-90, 0, 0], material: Mat.shader(OCEAN, { uniforms: { ...s }, mirror: true, reach: 1 }) })
            .sphere({ radius: 1.4, position: [-2.6, 1, 0], fill: '#c4301d', roughness: 0.4 })
            .box({ width: 1.6, height: 4.5, depth: 1.6, position: [2.6, 1.2, -1], rotation: [0, 30, 0], fill: '#e2d7c2', roughness: 0.7 })
            .plane({ width: 200, height: 200, rotation: [-90, 0, 0], position: [0, -6, 0], fill: '#8f8260', roughness: 1 }));
    },
});

/** Programs: a generated texture, a mesh a kernel fills, sorted particles on a computed buffer. */
export const GpuPieces = component3d({
    key: 'gpuPieces',
    render: (ctx) => {
        const weave = Tex.shader('fn texel(in: TexelIn) -> vec4f { let g = abs(fract(in.uv * 6.0) - 0.5); return vec4f(mix(vec3f(0.1, 0.3, 0.6), vec3f(0.95), smoothstep(0.42, 0.46, max(g.x, g.y))), 1.0); }', { width: 256, height: 256 });
        const hills = Gpu.program({
            types: 'struct Vtx { position: vec3f, normal: vec3f, uv: vec2f }',
            buffers: { verts: Gpu.buffer({ type: 'Vtx', count: 32 * 32 * 6 }) },
            passes: [Gpu.kernel(`fn at(p: vec2f) -> vec3f { return vec3f(p.x, sin(p.x * 2.0) * cos(p.y * 2.0) * 0.4, p.y); }
@compute @workgroup_size(64)
fn mesh(@builtin(global_invocation_id) id: vec3u) {
    let quad = id.x / 6u;
    let corner = array<vec2u, 6>(vec2u(0u, 0u), vec2u(0u, 1u), vec2u(1u, 0u), vec2u(1u, 0u), vec2u(0u, 1u), vec2u(1u, 1u))[id.x % 6u];
    let p = (vec2f(vec2u(quad % 32u, quad / 32u) + corner) / 32.0 - 0.5) * 2.4;
    let e = 0.02;
    verts[id.x] = Vtx(at(p), normalize(cross(at(p + vec2f(0.0, e)) - at(p), at(p + vec2f(e, 0.0)) - at(p))), p);
}`, { over: 'verts' })],
        });
        const ring = Gpu.program({
            types: 'struct Dot { position: vec3f, hue: f32 }',
            buffers: { dots: Gpu.buffer({ type: 'Dot', count: 60 }) },
            passes: [Gpu.kernel('@compute @workgroup_size(64) fn place(@builtin(global_invocation_id) id: vec3u) { let a = f32(id.x) / 60.0 * 6.2831853 + clock.time; dots[id.x] = Dot(vec3f(cos(a) * 1.1, 0.3 + 0.3 * sin(a * 2.0), sin(a) * 1.1), f32(id.x) / 60.0); }', { over: 'dots' })],
        });
        ctx.draw(new Graphics3D()
            .box({ width: 1.2, height: 1.2, depth: 1.2, position: [-2.4, 0, 0], rotation: [0, 30, 0], material: Mat.shader('fn surface(in: SurfaceIn) -> Surface { var s = new_surface(in); s.color = sample_weave(in.uv).rgb; return s; }', { textures: { weave } }) })
            .mesh(Geo.gpu({ vertices: hills.buffers.verts }), { material: Mat.lit({ fill: '#6f8f55', roughness: 0.9 }), position: [2.4, -0.2, 0] })
            .particles({
                count: 60, from: ring.buffers.dots, sort: 'depth',
                material: Mat.shader('fn vertex(in: VertexIn) -> Vertex { var v = new_vertex(in); let d = dots[in.instance]; v.position = billboard(in.position, d.position, 0.3); v.color = palette(d.hue, vec3f(0.5), vec3f(0.5), vec3f(1.0), vec3f(0.0, 0.33, 0.67)); return v; }\nfn shade(in: SurfaceIn) -> vec4f { return vec4f(in.color, smoothstep(0.5, 0.45, length(in.uv - 0.5)) * 0.8); }', { buffers: { dots: ring.buffers.dots }, transparent: true, depthWrite: false, reach: 2 }),
            })
            .plane({ width: 12, height: 8, rotation: [-90, 0, 0], position: [0, -0.8, 0], fill: '#c8c2b5', roughness: 0.9 }));
    },
});

/** A simulation a volume shows: a puff carried by a wind that turns, with fog around it. */
export const DriftingPuff = component3d({
    key: 'driftingPuff',
    state: { wind: Types.number(1) },
    render: (ctx, s) => {
        ctx.fog(Fog.volume('fn medium(in: VolumeIn) -> Medium { var m = new_medium(in); m.density = 0.05 * exp(-max(in.world.y + 0.8, 0.0)); m.albedo = vec3f(0.9); return m; }', { reach: 30 }));
        const puff = Gpu.sim({
            step: 1 / 30, checkpoint: 0.5,
            textures: { dye: Gpu.grid([32, 32, 32]) },
            uniforms: { wind: s.wind },
            passes: [Gpu.kernel(`struct Params { wind: f32 }
@compute @workgroup_size(4, 4, 4)
fn drift(@builtin(global_invocation_id) id: vec3u) {
    let size = vec3f(size_dye());
    let at = (vec3f(id) + 0.5) / size;
    let flow = vec3f(u.wind * 0.3, 0.5, 0.2 * sin(at.y * 6.0));
    let source = smoothstep(0.16, 0.06, distance(at, vec3f(0.35, 0.15, 0.5)));
    store_dye(id, vec4f(sample_dye(at - flow * clock.dt).x * 0.99 + source * clock.dt * 4.0, 0.0, 0.0, 0.0));
}`, { over: 'dye' })],
        });
        ctx.draw(new Graphics3D()
            .volume({ width: 3, height: 3, depth: 3, position: [0, 0.8, 0], material: Mat.volume('fn medium(in: VolumeIn) -> Medium { var m = new_medium(in); m.density = sample_dye(in.uvw).x * 8.0; m.albedo = vec3f(0.9, 0.85, 0.8); return m; }', { textures: { dye: puff.textures.dye }, steps: 48 }) })
            .sphere({ radius: 0.4, position: [0.9, 0.6, 0.6], fill: '#b03a2e', roughness: 0.4 })
            .plane({ width: 12, height: 8, rotation: [-90, 0, 0], position: [0, -0.8, 0], fill: '#c8c2b5', roughness: 0.9 }));
    },
});

const CELLS = [96, 54] as const;
/** Four functions across, and down how far out the points lie: around the center, then further and further off. */
const SPANS = [3, 40, 900, 20000] as const;

function noiseSamples(): Float32Array {
    const [w, h] = CELLS, out = new Float32Array(w * h * 4);
    const by = [(x: number, y: number) => noise(x, y), (x: number, y: number) => fbm(x, y), noise3, fbm3];
    for (let i = 0; i < w * h; i++) {
        const col = i % w, row = Math.floor(i / w), span = SPANS[Math.floor(row / h * 4)]!;
        // Off the grid of whole numbers, on both sides of zero.
        const p = [((col * 0.6180339) % 1 * 2 - 1) * span, ((row * 0.7548777 + col * 0.31) % 1 * 2 - 1) * span, ((col * 0.5698403 + row * 0.17) % 1 * 2 - 1) * span].map(Math.fround);
        out.set([p[0]!, p[1]!, p[2]!, by[Math.floor(col / w * 4)]!(p[0]!, p[1]!, p[2]!)], i * 4);
    }
    return out;
}
const SAMPLES = noiseSamples();
const NOISE_AT = 'fn noise_at(which: u32, p: vec3f) -> f32 { switch which { case 0u: { return noise(p.xy); } case 1u: { return fbm(p.xy); } case 2u: { return noise3(p); } default: { return fbm3(p); } } }';

/** Noise in code beside noise in a shader, in a kernel and in a surface: gray where all three agree, red where any does not. */
export const NoiseAgrees = component3d({
    key: 'noiseAgrees',
    render: (ctx) => {
        const [w, h] = CELLS;
        const program = Gpu.program({
            buffers: { samples: Gpu.buffer({ type: 'vec4f', count: w * h, init: SAMPLES }), worked: Gpu.buffer({ type: 'f32', count: w * h }) },
            passes: [Gpu.kernel(`${NOISE_AT}
@compute @workgroup_size(64) fn work(@builtin(global_invocation_id) id: vec3u) { worked[id.x] = noise_at((id.x % ${w}u) * 4u / ${w}u, samples[id.x].xyz); }`, { over: 'worked' })],
        });
        ctx.draw(new Graphics3D().plane({
            width: 16, height: 9,
            material: Mat.shader(`${NOISE_AT}
fn shade(in: SurfaceIn) -> vec4f {
    let cell = vec2u(vec2f(in.uv.x, 1.0 - in.uv.y) * vec2f(${w}.0, ${h}.0));
    let i = min(cell.y * ${w}u + cell.x, ${w * h - 1}u);
    let s = samples[i];
    let here = noise_at(cell.x * 4u / ${w}u, s.xyz);
    if (max(abs(here - s.w), abs(worked[i] - s.w)) > 1e-5) { return vec4f(1.0, 0.0, 0.0, 1.0); }
    return vec4f(vec3f(s.w), 1.0);
}`, { buffers: { samples: program.buffers.samples, worked: program.buffers.worked } }),
        }));
    },
});

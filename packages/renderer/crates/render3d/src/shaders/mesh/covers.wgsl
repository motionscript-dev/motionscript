// ─── All of a layer's material ──────────────────────────────────────────────
// @maps
// What it has beyond a colour, a roughness and a metalness, 18 vec4s from `l + 8` (renderer/covers.rs):
//  8 coat, its roughness, ior, the sheen's roughness     9 sheen, C_*
// 10 emission, how strong its bumps are                 11 brushed (twice its angle), film, its ior
// 12 the film's thickness; glass, its thickness, depth  13 the glass's tint
// 14 the tint of what comes through it, how much does   15 the slices of its colour and its measurements, projection, sharpness
// 16 where they lie, and how each goes on past its edge  18 where its colour does; in w 1 on uvs of its own, 2 over the box
// 20 the grid its repeat is hidden by                   21 noise of colour, roughness, bumps; 24 a noise colour's ends

const C_WHOLE: u32 = 1u;
const C_IOR: u32 = 2u;
const C_EMISSION: u32 = 4u;
const C_COAT: u32 = 8u;
const C_SHEEN: u32 = 16u;
const C_GLASS: u32 = 32u;
const C_BRUSHED: u32 = 64u;
const C_FILM: u32 = 128u;
const C_BODY: u32 = 256u;
const C_ROUGHNESS_MAP: u32 = 512u;
const C_METALNESS_MAP: u32 = 1024u;
const C_NORMAL_MAP: u32 = 2048u;
const C_MEASURED: u32 = 4096u;
const C_NOISE: u32 = 8192u;
const C_NORMAL_DOWN: u32 = 65536u;

// How what the pictures lie by goes from pixel to pixel: asked before any branch.
struct Step {
    uv: vec2<f32>,
    uv_dx: vec2<f32>,
    uv_dy: vec2<f32>,
    world_dx: vec3<f32>,
    world_dy: vec3<f32>,
    local_dx: vec3<f32>,
    local_dy: vec3<f32>,
};

struct Cover {
    color: vec4<f32>,
    roughness: f32,
    metalness: f32,
    normal: vec3<f32>,
};

struct Laid {
    uv: vec2<f32>,
    dx: vec2<f32>,
    dy: vec2<f32>,
};

fn laid_on(row: u32, p: vec2<f32>, dx: vec2<f32>, dy: vec2<f32>) -> Laid {
    let r0 = stack[row].xyz;
    let r1 = stack[row + 1u].xyz;
    return Laid(
        vec2<f32>(dot(r0, vec3<f32>(p, 1.0)), dot(r1, vec3<f32>(p, 1.0))),
        vec2<f32>(dot(r0.xy, dx), dot(r1.xy, dx)),
        vec2<f32>(dot(r0.xy, dy), dot(r1.xy, dy)),
    );
}

fn read_cover(t: texture_2d_array<f32>, sm: sampler, slice: f32, at: Laid, edges: u32, broken: bool, part: Patch) -> vec4<f32> {
    let i = i32(slice);
    if (broken) {
        return mix(textureSampleGrad(t, sm, at.uv + part.moves.xy, i, at.dx, at.dy), textureSampleGrad(t, sm, at.uv + part.moves.zw, i, at.dx, at.dy), part.mixed);
    }
    var uv = at.uv;
    if (edges != 0u) {
        let size = vec2<f32>(textureDimensions(t));
        let level = 0.5 * log2(max(max(dot(at.dx * size, at.dx * size), dot(at.dy * size, at.dy * size)), 1.0));
        let edge = min(0.5 * exp2(ceil(level)) / size, vec2<f32>(0.5));
        uv = vec2<f32>(held(uv.x, edges & 3u, edge.x), held(uv.y, edges >> 2u, edge.y));
    }
    return textureSampleGrad(t, sm, uv, i, at.dx, at.dy);
}

struct Pile {
    color: vec4<f32>,
    data: vec2<f32>,
    normal: vec3<f32>,
};

// What its pictures show at one place, on a surface that faces `n`.
fn cover_side(l: u32, bits: u32, at: Laid, side: i32, n: vec3<f32>, s: Step) -> Pile {
    let how = stack[l + 15u];
    let grid = stack[l + 20u].xy;
    let broken = BROKEN && grid.x > 0.0;
    var part: Patch;
    if (broken) {
        part = patch_of(at.uv, side, grid);
    }
    var out = Pile(vec4<f32>(1.0), vec2<f32>(1.0), n);
    if (how.x >= 0.0 && stack[l + 18u].w == 0.0) {
        out.color = read_cover(cover_color, cover_color_sampler, how.x, at, u32(stack[l + 16u].w), broken, part);
    }
    if (how.y >= 0.0) {
        let data = read_cover(cover_data, cover_data_sampler, how.y, at, u32(stack[l + 17u].w), broken, part);
        out.data = data.zw;
        if ((bits & C_NORMAL_MAP) != 0u) {
            let xy = data.xy * 2.0 - 1.0;
            let tilt = vec3<f32>(xy * stack[l + 10u].w, sqrt(max(1.0 - dot(xy, xy), 0.0)));
            let down = vec2<f32>(1.0, select(1.0, -1.0, (bits & C_NORMAL_DOWN) != 0u));
            out.normal = tilted_by(n, s.world_dx, -s.world_dy, at.dx * down, -at.dy * down, tilt);
        }
    }
    return out;
}

// What the layer is here, on a surface that faces `n`.
fn cover_at(l: u32, in: VsOut, n: vec3<f32>, s: Step) -> Cover {
    let bits = u32(stack[l + 9u].w);
    let to = stack[l + 7u];
    var out = Cover(vec4<f32>(stack[l].rgb, 1.0), to.x, to.y, n);
    let how = stack[l + 15u];
    if (how.x >= 0.0 || how.y >= 0.0) {
        var pile: Pile;
        let kind = u32(how.z);
        if (kind == 0u || kind == 3u) {
            var metres = vec2<f32>(1.0);
            if (kind == 3u) {
                metres = laid_by(in.lay, stack[l + 16u].xy, stack[l + 17u].xy);
            }
            pile = cover_side(l, bits, laid_on(l + 16u, s.uv * metres, s.uv_dx * metres, s.uv_dy * metres), 0, n, s);
        } else {
            // As `spot_at` has it.
            let world = kind == 2u;
            let p = select(in.local_pos, in.world_pos, world);
            let dx = select(s.local_dx, s.world_dx, world);
            let dy = select(s.local_dy, s.world_dy, world);
            let faces = normalize(select(in.local_normal, in.world_normal, world));
            let raw = pow(abs(faces), vec3<f32>(how.w));
            let w = raw / max(raw.x + raw.y + raw.z, 1e-6);
            let sg = select(vec3<f32>(-1.0), vec3<f32>(1.0), faces >= vec3<f32>(0.0));
            pile = Pile(vec4<f32>(0.0), vec2<f32>(0.0), vec3<f32>(0.0));
            for (var side = 0; side < 3; side = side + 1) {
                if (w[side] < 0.004) {
                    continue;
                }
                var at: Laid;
                if (side == 0) {
                    let k = vec2<f32>(-sg.x, 1.0);
                    at = laid_on(l + 16u, p.zy * k, dx.zy * k, dy.zy * k);
                } else if (side == 1) {
                    let k = vec2<f32>(1.0, -sg.y);
                    at = laid_on(l + 16u, p.xz * k, dx.xz * k, dy.xz * k);
                } else {
                    let k = vec2<f32>(sg.z, 1.0);
                    at = laid_on(l + 16u, p.xy * k, dx.xy * k, dy.xy * k);
                }
                let one = cover_side(l, bits, at, side, n, s);
                pile = Pile(pile.color + one.color * w[side], pile.data + one.data * w[side], pile.normal + one.normal * w[side]);
            }
            let kept = max(dot(w, step(vec3<f32>(0.004), w)), 1e-6);
            pile = Pile(pile.color / kept, pile.data / kept, normalize(pile.normal));
        }
        let own = stack[l + 18u].w;
        if (how.x >= 0.0 && own > 0.0) {
            let box = own > 1.5;
            let at = laid_on(l + 18u, select(s.uv, in.local_pos.xy, box), select(s.uv_dx, s.local_dx.xy, box), select(s.uv_dy, s.local_dy.xy, box));
            var whole: Patch;
            pile.color = read_cover(cover_color, cover_color_sampler, how.x, at, u32(stack[l + 16u].w), false, whole);
        }
        out.color = out.color * pile.color;
        if ((bits & C_ROUGHNESS_MAP) != 0u) {
            out.roughness = out.roughness * pile.data.x;
        }
        if ((bits & C_METALNESS_MAP) != 0u) {
            out.metalness = out.metalness * pile.data.y;
        }
        if ((bits & (C_NORMAL_MAP | C_ROUGHNESS_MAP)) == C_NORMAL_MAP) {
            out.roughness = widened(out.roughness, pow2(stack[l + 10u].w * pile.data.x));
        }
        out.normal = pile.normal;
    }
    if ((bits & C_NOISE) != 0u) {
        out.color = out.color * mix(stack[l + 24u], stack[l + 25u], noise_at(stack[l + 21u], in.local_pos).x);
    }
    if ((bits & (C_NOISE << 1u)) != 0u) {
        out.roughness = out.roughness * noise_at(stack[l + 22u], in.local_pos).x;
    }
    if ((bits & (C_NOISE << 2u)) != 0u) {
        let g = noise_at(stack[l + 23u], in.local_pos).yzw * (stack[l + 10u].w * NOISE_BUMP * rise(in));
        out.normal = bent(out.normal, s.world_dx, s.world_dy, dot(g, s.local_dx), dot(g, s.local_dy));
    }
    return out;
}

// How much of what two amounts add up to is the one laid over the other: what only says how that is follows it.
fn share_of(under: f32, over: f32, m: f32) -> f32 {
    return saturate(m * over / max(mix(under, over, m), 1e-4));
}

// `m` of layer `l` over what the fragment is made of so far.
fn cover_rest(l: u32, m: f32) {
    let bits = u32(stack[l + 9u].w);
    let clear = stack[l + 8u];
    let glows = stack[l + 10u];
    let finish = stack[l + 11u];
    let glass = stack[l + 12u];
    if ((bits & C_COAT) != 0u) {
        made.coat = vec2<f32>(mix(made.coat.x, clear.x, m), mix(made.coat.y, clear.y, share_of(made.coat.x, clear.x, m)));
    }
    if ((bits & C_IOR) != 0u) {
        made.ior = mix(made.ior, clear.z, m);
    }
    if ((bits & C_SHEEN) != 0u) {
        let sheen = stack[l + 9u].rgb;
        made.sheen = vec4<f32>(mix(made.sheen.rgb, sheen, m), mix(made.sheen.w, clear.w, share_of(max3(made.sheen.rgb), max3(sheen), m)));
    }
    if ((bits & C_EMISSION) != 0u) {
        made.emission = mix(made.emission, glows.rgb, m);
    }
    if ((bits & C_BRUSHED) != 0u) {
        let amount = length(made.brushed);
        let under = vec2<f32>(made.brushed.x * made.brushed.x - made.brushed.y * made.brushed.y, 2.0 * made.brushed.x * made.brushed.y) / max(amount, 1e-6);
        let twice = mix(under, finish.xy, m);
        let left = length(twice);
        let turned = 0.5 * atan2(twice.y, twice.x + select(0.0, 1e-9, left == 0.0));
        made.brushed = left * vec2<f32>(cos(turned), sin(turned));
    }
    if ((bits & C_FILM) != 0u) {
        let t = share_of(made.film.x, finish.z, m);
        made.film = vec3<f32>(mix(made.film.x, finish.z, m), mix(made.film.y, finish.w, t), mix(made.film.z, glass.x, t));
    }
    if ((bits & C_GLASS) != 0u) {
        let t = share_of(made.glass.x, glass.y, m);
        made.glass = vec3<f32>(mix(made.glass.x, glass.y, m), mix(made.glass.yz, glass.zw, t));
        made.tint = mix(made.tint, stack[l + 13u].rgb, t);
    }
    if ((bits & C_BODY) != 0u) {
        let body = stack[l + 14u];
        made.body = vec4<f32>(mix(made.body.rgb, body.rgb, share_of(made.body.w, body.w, m)), mix(made.body.w, body.w, m));
    }
    if ((bits & C_WHOLE) != 0u) {
        made.measured = mix(made.measured, select(0.0, 1.0, (bits & C_MEASURED) != 0u), m);
        made.occlusion = mix(made.occlusion, 1.0, m);
        made.solid = mix(made.solid, 1.0, m);
        made.unseen = made.unseen * (1.0 - m);
    }
}
// @end

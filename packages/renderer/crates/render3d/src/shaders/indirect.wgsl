// What each point of the wide view (`mesh/prepass.wgsl`) sees of its surroundings: how much of the open, and what light the
// scene nearby sends it in place of the rest. A slice of the hemisphere at a time, in the plane of the way to the eye: the
// points it crosses each hide a part of it, and what is behind them shows again past their thickness.

struct IndirectU {
    // from texels to view space at a distance of one: scale, offset
    rays: vec4<f32>,
    // width, height, orthographic, how many texels lie past the picture
    size: vec4<f32>,
    // reach, how thick things are taken to be, strength, strength of the bounce
    a: vec4<f32>,
    // moves the pattern of a sample of many; w how wide the pattern is averaged
    turn: vec4<f32>,
};
@group(0) @binding(0) var<uniform> u: IndirectU;
// `packed_shape`
@group(0) @binding(1) var shape_tex: texture_2d<f32>;
// The light each point sends; for the second pass, what the first found.
@group(0) @binding(2) var light_tex: texture_2d<f32>;
@group(0) @binding(3) var linear_sampler: sampler;
// How far off the nearest face turned away is.
@group(0) @binding(4) var far_tex: texture_2d<f32>;

const PI: f32 = 3.141592653589793;
// As in mesh/indirect.wgsl.
const WIDE_FAR: f32 = 60000.0;
// As in mesh/prepass.wgsl.
const WIDE_BRIGHTEST: f32 = 16.0;
const KINDS_FROM: u32 = 115712u;
const STEPS: i32 = 4;
override BOUNCE: bool = true;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    let uv = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    return vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
}

// A small bright place, which few looks find, is averaged as less than it is: a little dark rather than speckled.
const SOFTER: f32 = 1.0;
fn brightness(c: vec3<f32>) -> f32 {
    return max(c.r, max(c.g, c.b));
}

// Not of length one.
fn normal_of(packed: vec4<f32>) -> vec3<f32> {
    let z = 1.0 - abs(packed.x) - abs(packed.y);
    let t = saturate(-z);
    return vec3<f32>(packed.xy + select(vec2<f32>(t), vec2<f32>(-t), packed.xy >= vec2<f32>(0.0)), z);
}

// `packed_kinds`: how bright its colour is, and how much of what it sends comes from all around it and is light of its own.
fn kinds_of(light: vec4<f32>) -> vec3<f32> {
    let steps = max(bitcast<u32>(light.a) >> 13u, KINDS_FROM) - KINDS_FROM;
    return vec3<f32>(vec3<u32>(steps % 64u, (steps / 64u) % 21u, steps / 1344u)) / vec3<f32>(63.0, 20.0, 21.0);
}

// A surface's colour, by the light it sends: that is mostly white.
fn color_of(light: vec3<f32>, value: f32) -> vec3<f32> {
    return light * (value / max(brightness(light), 1e-6));
}

fn along(d: f32) -> f32 {
    return select(d, 1.0, u.size.z > 0.5);
}

// The view-space point at `t` in texels, `d` along the view.
fn position_at(t: vec2<f32>, d: f32) -> vec3<f32> {
    return vec3<f32>((t * u.rays.xy + u.rays.zw) * along(d), -d);
}

// Sebastien Lagarde's, to 7e-5.
fn angle_of(c: f32) -> f32 {
    let x = abs(c);
    let r = sqrt(max(1.0 - x, 0.0)) * (((-0.0187293 * x + 0.0742610) * x - 0.2121144) * x + 1.5707288);
    return select(r, PI - r, c < 0.0);
}

// A slice, its zero the way to the eye: its normal, and the light it gets up to that zero and in all.
struct Slice {
    c: f32,
    s: f32,
    first: f32,
    total: f32,
};

// How much of the light a white matt surface gets from its slice comes from before the way (`c` along the eye's, `s` across it),
// on the side `way` (-1 or 1).
fn before(slice: Slice, c: f32, s: f32, way: f32) -> f32 {
    let l = inverseSqrt(max(c * c + s * s, 1e-20));
    let x = c * l;
    let y = s * l;
    if (x * slice.c + y * slice.s <= 0.01) {
        // Under the surface.
        return 0.5 + 0.5 * way;
    }
    // The integral of cos(t - normal) |sin t| from the eye's way on.
    let t = angle_of(x);
    let up = (0.25 * slice.c - 0.25 * (x * x - y * y) * slice.c - 0.5 * x * y * slice.s) * sign(y) + 0.5 * t * slice.s;
    return (up - slice.first) / slice.total;
}

// Whether the faces at `a` and `b`, seen at the texels `s` and `t`, go on until they meet: past there, the second is what is seen.
fn meets(a: vec3<f32>, n: vec3<f32>, s: vec2<f32>, b: vec3<f32>, m: vec3<f32>, t: vec2<f32>) -> bool {
    // The plane through the eye and the edge where the two meet.
    var edge = dot(a, n) * m - dot(b, m) * n;
    var past = 0.0;
    if (u.size.z > 0.5) {
        edge = n.z * m - m.z * n;
        past = n.z * dot(b, m) - m.z * dot(a, n);
    }
    let first = dot(vec3<f32>(s * u.rays.xy + u.rays.zw, -1.0), edge) - past;
    let last = dot(vec3<f32>(t * u.rays.xy + u.rays.zw, -1.0), edge) - past;
    if (first * last >= 0.0) {
        return false;
    }
    let k = first / (first - last);
    let beyond = mix(s, t, mix(k, 1.0, 0.25));
    // Too close to tell, and then as little lies between.
    if (distance(beyond, t) < 1.5) {
        return false;
    }
    let there = textureLoad(shape_tex, vec2<i32>(beyond), 0);
    let off = position_at(floor(beyond) + 0.5, there.z + there.w) - b;
    return pow(dot(off, m), 2.0) < 0.0025 * dot(off, off) * dot(m, m);
}

// How much of what is so far off counts, of the reach.
fn hold(far: f32) -> f32 {
    return 1.0 - smoothstep(0.6, 1.0, far);
}

// How bright a light may be there. Of a small one so few looks find anything that each would leave a square of its own.
fn fair(texel: vec2<i32>) -> f32 {
    var wide = 0.0;
    for (var i = 0; i < 4; i = i + 1) {
        let side = (vec2<i32>(i & 1, i >> 1u) * 2 - 1) * 4;
        wide = wide + 0.25 * step(0.5, kinds_of(textureLoad(light_tex, texel + side, 0)).z);
    }
    return mix(1.0, WIDE_BRIGHTEST, wide * wide);
}

// How the 4x4 texels `fs_even` averages share out the ways to look and where along them. Four such squares, which `fs_wider`
// averages, each look between the ways of the others and elsewhere along them.
const TURNS = array<f32, 16>(0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
const PLACES = array<f32, 16>(5.0, 12.0, 9.0, 0.0, 2.0, 11.0, 14.0, 7.0, 13.0, 4.0, 1.0, 8.0, 10.0, 3.0, 6.0, 15.0);
const SQUARES = array<f32, 4>(0.0, 2.0, 3.0, 1.0);

@fragment
fn fs_gather(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let here = textureLoad(shape_tex, vec2<i32>(pos.xy), 0);
    let d = here.z + here.w;
    if (d >= WIDE_FAR * 0.99) {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    let n = normalize(normal_of(here));
    let p = position_at(pos.xy, d);
    let v = select(normalize(-p), vec3<f32>(0.0, 0.0, 1.0), u.size.z > 0.5);
    let reach = u.a.x;
    let thick = u.a.y;
    let cell = (u32(pos.x) & 3u) + 4u * (u32(pos.y) & 3u);
    let square = ((u32(pos.x) >> 2u) & 1u) + 2u * ((u32(pos.y) >> 2u) & 1u);
    let turn = fract((TURNS[cell] + (SQUARES[square] + 0.5) / 4.0) / 16.0 + u.turn.x);
    let place = fract((PLACES[cell] + 0.5) / 16.0 + SQUARES[square] / 4.0 + u.turn.y);
    let nudge = fract(turn * 7.0 + place * 3.0 + u.turn.z);
    // The way the surface leans, across the eye's. Slices along it count for more, so they are looked at more often: `lean` is by
    // how much, and `phi` where the share of them all is `turn`.
    let facing = clamp(dot(n, v), 0.0, 1.0);
    let leans = n - v * facing;
    let tilt = length(leans);
    var side = leans / max(tilt, 1e-6);
    if (tilt < 1e-3) {
        side = normalize(cross(select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(v.y) > 0.9), v));
    }
    let more = angle_of(facing) * tilt;
    let lean = more / (2.0 * facing + more + 1e-3);
    var phi = turn * PI;
    for (var i = 0; i < 3; i = i + 1) {
        phi = phi - (phi + 0.5 * lean * sin(2.0 * phi) - turn * PI) / (1.0 + lean * cos(2.0 * phi));
    }
    let way = cos(phi) * side + sin(phi) * cross(v, side);

    var hidden = 0.0;
    var light = vec3<f32>(0.0);
    // The normal in the slice's plane.
    let own = vec2<f32>(dot(n, v), dot(n, way));
    let share = length(own);
    if (share < 1e-3) {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    var slice: Slice;
    slice.c = own.x / share;
    slice.s = own.y / share;
    let g = angle_of(slice.c) * sign(slice.s);
    slice.first = -0.25 * (2.0 * slice.c + (2.0 * g - PI) * slice.s);
    slice.total = slice.c + g * slice.s;

    // The way on the picture, in texels for each unit of the scene's.
    var on = way.xy / u.rays.xy;
    if (u.size.z < 0.5) {
        on = (way.xy * d + p.xy * way.z) / (d * d * u.rays.xy);
    }
    let rate = length(on);
    // Wider than this, steps are too far apart to say what is between.
    let far = min(rate * reach, 0.5 * u.size.y);
    if (far < 1.0) {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    on = on / rate;
    var mine = vec3<f32>(0.0);
    if (BOUNCE) {
        let sent = textureLoad(light_tex, vec2<i32>(pos.xy), 0);
        mine = color_of(sent.rgb, kinds_of(sent).x);
    }
    var taken = 0u;
    for (var s = -1.0; s < 1.5; s = s + 2.0) {
        var last = 0.5 + 0.5 * s;
        var from_eye = 0.0;
        var from_me = 0.0;
        var held = 1.0;
        var from_here = vec3<f32>(0.0);
        var face = n;
        var from_t = pos.xy;
        for (var k = 0; k < STEPS; k = k + 1) {
            let r = (f32(k) + place) / f32(STEPS);
            let off = max(far * r * sqrt(r), f32(k) + 1.0);
            let t = pos.xy + on * (s * off);
            let edge = min(min(t.x, t.y), min(u.size.x - t.x, u.size.y - t.y));
            if (off > far || edge <= 0.0) {
                break;
            }
            let texel = vec2<i32>(t);
            let there = textureLoad(shape_tex, texel, 0);
            let e = there.z + there.w;
            if (e >= WIDE_FAR * 0.99) {
                continue;
            }
            // Where the way itself meets the face the texel shows.
            let m = normal_of(there);
            let xy = t * u.rays.xy + u.rays.zw;
            let moved = (vec2<f32>(texel) + 0.5 - t) * u.rays.xy;
            var f = 0.0;
            if (u.size.z > 0.5) {
                f = dot(moved, m.xy) / select(-m.z, -1e-3, m.z < 1e-3);
            } else {
                f = e * dot(moved, m.xy) / min(dot(vec3<f32>(xy, -1.0), m), -1e-3);
            }
            f = e + clamp(f, -0.05 * e, 0.05 * e);
            let at = vec3<f32>(xy * along(f), -f);
            let to = at - p;
            let c = dot(to, v);
            if (dot(to, n) <= 0.01 * length(to)) {
                // Level with the surface, or under it.
                last = 0.5 + 0.5 * s;
                held = 1.0;
                from_me = length(to);
                from_eye = c;
                from_here = to;
                from_t = t;
                face = m;
                continue;
            }
            // Steps of one thing, one face, or two that meet in a corner: nothing shows between.
            let gap = to - from_here;
            let on_mine = dot(gap, m);
            let on_last = dot(gap, face);
            let level = 0.0025 * dot(gap, gap);
            var joined = abs(c - from_eye) < thick || (on_mine * on_mine < level * dot(m, m) && on_last * on_last < level * dot(face, face));
            if (!joined && on_mine < 0.0 && on_last > 0.0) {
                joined = meets(from_here + p, face, from_t, at, m, t);
            }
            // What is about to leave its reach lets go first.
            let far_off = length(to);
            let holds = hold(far_off / reach);
            let across = dot(to, way);
            let front = before(slice, c, across, s);
            var back = front;
            var near = holds;
            if (joined) {
                back = last;
                // Over all of what lies between, by its ends and what the way halfway meets.
                let halfway = length(to * from_me + from_here * far_off) / (far_off + from_me);
                near = (held + holds + 4.0 * hold(halfway / reach)) / 6.0;
            } else {
                // As thick as it is seen to be, by its near side and its far one.
                var deep = thick;
                if (there.w >= 0.0) {
                    deep = max(textureLoad(far_tex, texel, 0).r - e, 0.0) * select(length(vec3<f32>(xy, 1.0)), 1.0, u.size.z > 0.5);
                }
                back = before(slice, c - deep, across, s);
                // It is nearer further back, as far as level with here.
                let low = c - min(deep, max(c, 0.0));
                near = (holds + 4.0 * hold(length(vec2<f32>(across, 0.5 * (c + low))) / reach) + hold(length(vec2<f32>(across, low)) / reach)) / 6.0;
            }
            last = front;
            held = holds;
            from_me = far_off;
            from_eye = c;
            from_here = to;
            from_t = t;
            face = m;
            let from_bit = u32(clamp(min(front, back) * 32.0 + nudge, 0.0, 32.0));
            let to_bit = u32(clamp(max(front, back) * 32.0 + nudge, 0.0, 32.0));
            if (to_bit <= from_bit || near <= 0.0) {
                continue;
            }
            let bits = (0xffffffffu >> (32u - (to_bit - from_bit))) << from_bit;
            let fresh = countOneBits(bits & ~taken);
            taken = taken | bits;
            if (fresh == 0u) {
                continue;
            }
            // And what is about to leave the view.
            let counts = f32(fresh) / 32.0 * near * smoothstep(0.0, 0.5 * u.size.w, edge);
            hidden = hidden + counts;
            if (BOUNCE) {
                var sent = textureLoad(light_tex, texel, 0);
                // Its far side is not in the view: the light all around it is as good a guess as there is.
                let turned = dot(m, to) >= 0.0;
                let kinds = kinds_of(sent);
                if (kinds.z > 0.5) {
                    sent = vec4<f32>(sent.rgb * min(1.0, fair(texel) / max(brightness(sent.rgb), 1e-6)), sent.a);
                }
                let color = color_of(sent.rgb, kinds.x);
                // Of what lights it from all around, this surface stands in the way of the part its plane fills, and sends its own
                // back: two faces that light each other for ever.
                let facing_me = select(m, m - to * (2.0 * dot(m, to) / dot(to, to)), turned);
                let between = holds * (0.5 - 0.5 * dot(facing_me, n) / max(length(facing_me), 1e-6));
                let gets = kinds.y * (1.0 - between) * (1.0 + between * mine) / max(1.0 - between * between * mine * color, vec3<f32>(1e-3));
                // Its own light leaves it on all sides.
                light = light + sent.rgb * (gets + kinds.z + select(1.0 - kinds.y - kinds.z, 0.0, turned)) * counts;
            }
        }
    }
    return vec4<f32>(light / (1.0 + SOFTER * brightness(light)), 1.0 - hidden);
}

// The pattern averaged out over 4x4 texels, as far as they lie on the same face.
@fragment
fn fs_even(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let here = textureLoad(shape_tex, vec2<i32>(pos.xy), 0);
    let d = here.z + here.w;
    if (d >= WIDE_FAR * 0.99) {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    let n = normalize(normal_of(here));
    let plane = dot(position_at(pos.xy, d), n);
    let near = 1.0 / (3.0 * abs(u.rays.y) * along(d) + 1e-3 * d);
    let texel = 1.0 / u.size.xy;
    var sum = vec4<f32>(0.0);
    var weight = 0.0;
    // The sixteen from two before to one after, or from one before to two after, half and half.
    for (var i = 0; i < 4; i = i + 1) {
        let corner = floor(pos.xy) + vec2<f32>(f32(i & 1), f32(i >> 1u)) * 2.0;
        let uv = corner * texel;
        let there = textureGather(2, shape_tex, linear_sampler, uv);
        let x = (vec4<f32>(-0.5, 0.5, 0.5, -0.5) + corner.x) * u.rays.x + u.rays.z;
        let y = (vec4<f32>(0.5, 0.5, -0.5, -0.5) + corner.y) * u.rays.y + u.rays.w;
        let q = select(there, vec4<f32>(1.0), u.size.z > 0.5) * (x * n.x + y * n.y) - there * n.z;
        let turned = abs(textureGather(0, shape_tex, linear_sampler, uv) - here.x) + abs(textureGather(1, shape_tex, linear_sampler, uv) - here.y);
        let w = max(1.0 - abs(q - plane) * near, vec4<f32>(0.0)) * saturate(1.5 - 2.0 * turned);
        weight = weight + dot(w, vec4<f32>(1.0));
        sum.a = sum.a + dot(w, textureGather(3, light_tex, linear_sampler, uv));
        if (BOUNCE) {
            sum.r = sum.r + dot(w, textureGather(0, light_tex, linear_sampler, uv));
            sum.g = sum.g + dot(w, textureGather(1, light_tex, linear_sampler, uv));
            sum.b = sum.b + dot(w, textureGather(2, light_tex, linear_sampler, uv));
        }
    }
    // Alone on its face.
    return select(sum / max(weight, 1e-3), textureLoad(light_tex, vec2<i32>(pos.xy), 0), weight < 0.05);
}

// The same over the squares around.
@fragment
fn fs_wider(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let texel = vec2<i32>(pos.xy);
    let here = textureLoad(shape_tex, texel, 0);
    let d = here.z + here.w;
    if (d >= WIDE_FAR * 0.99) {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    let n = normalize(normal_of(here));
    let plane = dot(position_at(pos.xy, d), n);
    let near = 1.0 / (3.0 * abs(u.rays.y) * along(d) + 1e-3 * d);
    let own = textureLoad(light_tex, texel, 0);
    var c = own;
    let last = vec2<i32>(u.size.xy) - 1;
    for (var i = 0; i < 4; i = i + 1) {
        let other = clamp(texel + vec2<i32>(i & 1, i >> 1u) * 4 - 2, vec2<i32>(0), last);
        let there = textureLoad(shape_tex, other, 0);
        let off = dot(position_at(vec2<f32>(other) + 0.5, there.z + there.w), n) - plane;
        let w = max(1.0 - abs(off) * near, 0.0) * saturate(4.0 * dot(normalize(normal_of(there)), n) - 3.0);
        // In place of one on another face, itself: or it would be as light as what lies further from the corner.
        c = c + (textureLoad(light_tex, other, 0) - own) * (0.25 * w);
    }
    // As much more or less as asked.
    let seen = pow(saturate(c.a), u.a.z);
    let light = c.rgb / max(1.0 - SOFTER * brightness(c.rgb), 0.05);
    return vec4<f32>(light * (u.a.w * (1.0 - seen) / max(1.0 - c.a, 1e-3)), seen);
}

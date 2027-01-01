// ─── What hides a soft box ──────────────────────────────────────────────────
// Its map is seen from one point of the panel (`shadows[slot].at`), and rays go over it from the face to points all over the panel.
// The ray to a point `o` half widths and heights aside from there is at `a + o * w` on the map where what is `w` nearer to the
// light would be, in texels of the panel's own blur; so what hides that point is where the map holds something about that near.

// How many rays a pixel casts, and one that shares none with its neighbours. A sampled frame casts fewer in each sample, about as many
// over all of them.
const RAYS: i32 = 6;
const LONE_RAYS: i32 = 8;
// How much nearer to the face each step along one is.
const PACE: f32 = 1.8;
// More of them than cross the largest map.
const STEPS: i32 = 24;
// The same for the looks around that say where rays are needed.
const GLANCES: i32 = 5;
const GLANCE: f32 = 2.6;
// How much nearer or farther than the ray what hides it may be. The map knows only the side of a thing that the light sees: a ray that
// leaves its shadow just under that side went through the thing.
const THIN: f32 = 0.745;
const THICK: f32 = 1.8;
// How far behind the side of it that the light sees a ray is checked to meet it, as a part of how near to the light that is.
const BEHIND: f32 = 0.8;
// How far over the face, in texels, begins what can hide it.
const CLEAR: f32 = 1.5;
// Past this much of the map's width, what blurs that far is so close to a sample's part of the panel that it hides all of it, and what
// else the map would say of there.
const CLOSE: f32 = 0.0625;
// How many texels of the wide view a shadow blurs to each side where its picture begins to say it.
const NARROW: f32 = 2.0;

// A soft box as a face sees it over its map.
struct Panel {
    layer: i32,
    // The level of it that was drawn into, and how wide that is.
    base: i32,
    size: f32,
    // Where the face is on the map.
    a: vec2<f32>,
    z: f32,
    // How high over the face's plane, seen from the light, a point of the map is: by how far it is off `a`, and how much nearer; and
    // from where on that counts.
    across: vec3<f32>,
    over: f32,
    // Texels of blur for all the depth by the panel's shorter side, and its half width and height next to half of that.
    blur: f32,
    shape: vec2<f32>,
    // Whether something may hide it that is farther aside than its map holds.
    widest: bool,
    // The way to where the map is seen from, and to the panel's front.
    middle: vec3<f32>,
    back: vec3<f32>,
    // How wide a texel is there.
    texel: f32,
    // As far as anything blurs here.
    most: f32,
}

fn panel_of(slot: i32, light: LightU, world: vec3<f32>) -> Panel {
    var p: Panel;
    p.layer = i32(frame.shadows[slot].info.y);
    p.base = i32(frame.shadow_layers[p.layer].blend.y);
    p.size = f32(textureDimensions(shadow_tex).x >> u32(p.base));
    let matrix = frame.shadow_layers[p.layer].matrix;
    let reach = frame.shadow_layers[p.layer].reach;
    p.back = -vec3<f32>(matrix[0].w, matrix[1].w, matrix[2].w);
    p.middle = frame.shadows[slot].at.xyz - world;
    let side = direction_of(light.direction.xyz);
    let top = direction_of(light.ground.xyz);

    // The face of a round shape can look away from a light its normal still faces.
    let face = select(lit_normal, lit_face, dot(lit_face, lit_normal) > 0.5);
    let away = dot(p.middle, p.back);
    p.texel = reach.w * max(away, 0.0);
    // A map has room for all that casts, up to the widest. What is farther aside than that holds is looked for at its edge, as if it
    // were as much farther ahead.
    p.widest = frame.shadow_layers[p.layer].blend.z > 0.5;
    var ahead = 0.0;
    if (p.widest) {
        ahead = max(max(abs(dot(p.middle, side)), abs(dot(p.middle, top))) / (reach.w * p.size * 0.499) - away, 0.0);
    }
    let on_map = matrix * vec4<f32>(world + lit_normal * lit_bulge + face * (p.texel * 0.5) - p.back * ahead, 1.0);
    p.a = on_map.xy / max(on_map.w, 1e-6);
    p.z = on_map.z / on_map.w;
    p.across = vec3<f32>(dot(face, side), -dot(face, top), dot(face, p.middle) / frame.shadow_layers[p.layer].blend.w) * reach.w;
    p.over = dot(face, p.back) * ahead / max(away + ahead, 1e-6) + CLEAR * reach.w;

    let halves = vec2<f32>(length(light.direction.xyz), length(light.ground.xyz));
    p.shape = vec2<f32>(halves.x, -halves.y) / max(min(halves.x, halves.y), 1e-12);
    // The map says it for as much of the panel as it was made for.
    p.blur = reach.x / frame.shadows[slot].at.w;
    // As far as anything can blur there: what casts begins no nearer to the light than the map.
    p.most = min(p.z * p.blur, p.size);
    return p;
}

// How much nearer to the light than the face what the map holds at `aside` is, in texels of blur; nothing that isn't over the face.
fn hides_at(p: Panel, aside: vec2<f32>) -> f32 {
    let at = floor(p.a + aside);
    let there = clamp(at, vec2<f32>(0.0), vec2<f32>(p.size - 1.0));
    let nearer = p.z - textureLoad(shadow_tex, vec2<i32>(there), p.layer, p.base);
    let hides = dot(p.across, vec3<f32>(there + 0.5 - p.a, nearer)) > p.over && (p.widest || all(there == at));
    return select(0.0, nearer * p.blur, hides);
}

// Where the looks are, −1…1, and how far along a step each begins. The four pixels drawn together share a grid of them, each point in
// a row and a column of its own; the next four have theirs somewhere else within the same rows and columns, so the map is read in
// nearly the same places all over. Moved by grain, they would find the edge of a faint shadow here and there, as specks.
fn panel_point(frag: vec2<f32>, i: i32) -> vec3<f32> {
    let at = vec2<i32>(frag);
    let quad = vec2<i32>(at.x >> 1u, at.y >> 1u) & vec2<i32>(1);
    let nth = (at.x & 1) + 2 * (at.y & 1) + 4 * i;
    let column = f32(nth) + 0.125 + 0.25 * f32(quad.x + 2 * quad.y);
    let row = f32(reverseBits(u32(nth)) >> 27u) + 0.125 + 0.25 * f32(quad.y + 2 * (quad.x ^ quad.y));
    return vec3<f32>(vec2<f32>(column, row) / 16.0 - 1.0, fract(0.5 + f32(nth) * 0.6180340));
}

// Two numbers that differ from four pixels drawn together to the next four, as evenly as grain can.
fn quad_noise(frag: vec2<f32>) -> vec2<f32> {
    let quad = floor(frag * 0.5);
    return vec2<f32>(interleaved_gradient_noise(quad), interleaved_gradient_noise(quad.yx + vec2<f32>(47.0, 17.0)));
}

// The points of `rays` for a pixel: one lattice for all that `pixels` of them cast, of which it is the one `mine`, moved by `turn`, and
// how far along a step each begins.
fn ray_point(mine: i32, pixels: i32, i: i32, rays: i32, turn: vec2<f32>) -> vec3<f32> {
    let nth = f32(mine + pixels * i);
    return vec3<f32>(2.0 * fract(vec2<f32>((nth + 0.5) / f32(pixels * rays), nth * 0.6180340) + turn) - 1.0, fract(0.5 + nth * 0.7548777));
}

// How many looks around find something between here and the panel, one at each scale, and how near to the light the least
// and the most of it is, as their logarithms.
fn panel_looks(p: Panel, frag: vec2<f32>) -> vec3<f32> {
    var out = vec3<f32>(0.0, -32.0, 0.0);
    var w = p.most;
    for (var i = 0; i < GLANCES; i = i + 1) {
        let o = panel_point(frag, i);
        let far = w * pow(GLANCE, -o.z);
        let hides = hides_at(p, p.shape * o.xy * far);
        if (hides > 0.0 && hides >= max(abs(o.x), abs(o.y)) * far) {
            let near = log2(max(hides, 1.0));
            out = vec3<f32>(out.x + 1.0, max(out.y, -near), max(out.z, near));
        }
        w = w / GLANCE;
    }
    // And one right there: what stands on the face hides the light too near to it for the others.
    let hides = hides_at(p, vec2<f32>(0.0));
    if (hides > 0.0) {
        let near = log2(max(hides, 1.0));
        out = vec3<f32>(out.x + 1.0, max(out.y, -near), max(out.z, near));
    }
    return out;
}

// How much of the light over the rays comes, how much would, and how sharply the rest is cut off: one over how many `lit_pixel` each blurs to
// both sides, at most 1, or one ray past something close would speak for all.
struct Rays {
    // Over all of the panel,
    all: vec3<f32>,
    // and over `part` of it around the map's own point, where that is over 0.
    around: vec3<f32>,
}

// `off`: how far from its map's own point the panel's middle is. `least` and `most`: how near to the light what hides it is. One loop for
// both sums, as a compiler writes this out wherever it is called: it is most of what a soft box takes to compile.
fn panel_rays(p: Panel, light: LightU, n: vec3<f32>, mine: i32, pixels: i32, off: vec2<f32>, least: f32, most: f32, rays: i32, turn: vec2<f32>, part: f32) -> Rays {
    var sums = Rays(vec3<f32>(0.0), vec3<f32>(0.0));
    for (var i = 0; i < select(rays, 2 * rays, part > 0.0); i = i + 1) {
        let around = i >= rays;
        let end = max(select(least, min(1.0 / part, most), around) * 0.8, 1.0);
        let close = select(1e9, p.size * CLOSE / part, around && part < 1.0);
        let point = ray_point(mine, pixels, select(i, i - rays, around), rays, turn);
        let o = select(point.xy + off, point.xy * part, around);
        let to = p.middle + light.direction.xyz * o.x + light.ground.xyz * o.y;
        let square = dot(to, to);
        let sends = max(dot(to, n), 0.0) * max(dot(to, p.back), 0.0) / (square * square);
        // A part of it may reach past its edge.
        if (sends > 0.0 && all(abs(o - off) < vec2<f32>(1.0001))) {
            // A bump still faces some of it that the face it is on doesn't.
            var lit = saturate(4.0 * dot(to, lit_normal) / max(dot(to, n), 1e-12));
            let on = p.shape * o;
            // Down from the light to the face. Whatever is still over the ray where it leaves the map hides it.
            var w = most * pow(PACE, 0.5 - point.z);
            var under = select(w * THICK, 1e9, most >= p.most);
            var edge = 0.0;
            for (var step = 0; step < STEPS; step = step + 1) {
                let last = w < end;
                let hides = hides_at(p, on * min(w, p.most));
                if (hides > select(w * THIN, 0.0, last) && (hides <= under || hides > close)) {
                    // The last step takes what is at any height, so it asks if the ray is behind it there: something narrow would shade too wide.
                    if (!last || hides_at(p, on * min(hides * BEHIND, p.most)) > 0.0) {
                        lit = 0.0;
                        edge = min(2.0 * lit_pixel / (p.texel * hides), 1.0);
                    }
                }
                if (last || lit == 0.0) {
                    break;
                }
                w = w / PACE;
                under = w * THICK;
            }
            let sent = sends * vec3<f32>(lit, 1.0, edge);
            if (around) {
                sums.around = sums.around + sent;
            } else {
                sums.all = sums.all + sent;
            }
        }
    }
    return sums;
}

// Which of the four pixels drawn together it is.
fn of_quad(frag: vec2<f32>) -> i32 {
    let at = vec2<i32>(frag) & vec2<i32>(1);
    return at.x + 2 * at.y;
}

// How far the panel's middle is from where its map is seen from, in half widths and heights.
fn panel_off(slot: i32, light: LightU) -> vec2<f32> {
    let to = light.position.xyz - frame.shadows[slot].at.xyz;
    return vec2<f32>(dot(to, light.direction.xyz) / dot(light.direction.xyz, light.direction.xyz),
        dot(to, light.ground.xyz) / dot(light.ground.xyz, light.ground.xyz));
}

// Whether a script gets to know a light's shadow.
fn tells(light: LightU) -> bool {
    return RESPONDS || (SHADES && light.info.w > 0.0);
}

// How much of the panel's light comes, and how much would: from `least` to `most` of the way to it, over `rays`. One of an export's
// samples is looked at whole. Each has a map seen from another point of the panel, but the light comes from all of it in
// every one: it guesses at the whole panel, and takes back what is wrong with that by what it sees of the part around its point.
// `told`: a script gets to know it, which may do anything with it, so that each sample has to be a share.
fn panel_seen(light: LightU, n: vec3<f32>, frag: vec2<f32>, flux: f32, p: Panel, off: vec2<f32>, least: f32, most: f32, rays: i32, told: bool) -> vec2<f32> {
    let slot = i32(light.info.y);
    let sample = frame.shadows[slot].info.w == SHARP;
    let part = select(0.0, frame.shadows[slot].at.w, sample);
    if (sample && hides_at(p, vec2<f32>(0.0)) * part > p.size * CLOSE) {
        return vec2<f32>(0.0, 1.0);
    }
    let count = select(rays, clamp(i32(round(8.0 * part)), 2, RAYS), sample);
    // Each sample has points of its own.
    let turn = select(quad_noise(frag), fract(off * vec2<f32>(5.31, 7.77)), sample);
    let got = panel_rays(p, light, n, of_quad(frag), 4, off, select(least, 1.0, sample), select(most, max(p.most, 1.0), sample), count, turn, part);
    if (!sample) {
        return got.all.xy;
    }
    let guess = got.all.x / max(got.all.y, 1e-20);
    // What is around that point sends more or less than the rest. Over all samples that evens out, and only how they differ from this
    // one's guess is left to them.
    let area = 4.0 * length(cross(light.direction.xyz, light.ground.xyz));
    let even = area / (f32(count) * PI);
    let dense = frame.shadow_layers[p.layer].blend.x;
    if (told) {
        // `flux` takes off what is under the face's horizon, down to nothing and less, but no light comes from there.
        let middle = p.middle + light.direction.xyz * off.x + light.ground.xyz * off.y;
        let whole = dot(middle, n) > abs(dot(light.direction.xyz, n)) + abs(dot(light.ground.xyz, n));
        let comes = max(select(got.all.y * even, flux, whole), 1e-20);
        let near = got.around.x / max(got.around.y, 1e-20);
        return vec2<f32>(mix(guess, near, min(got.around.y * even / (comes * dense), 1.0)), 1.0);
    }
    let share = area / (f32(count) * PI * max(flux, 1e-6) * dense);
    return vec2<f32>(max(guess + (got.around.x - guess * got.around.y) * share, 0.0), 1.0);
}

// How far the shadow is asked for from off the surface (`raise_face`, 0-1), where the pictures don't have it.
var<private> raised: f32 = 0.0;

// What the soft boxes' pictures say of one where `find_wide` was told: how much of its light comes, and how far that is all there is to
// say. What draws a sharp edge is seen better by a pixel's own rays, and so is what isn't in the wide view.
fn panel_picture(slot: i32) -> vec2<f32> {
    if (frame.places.x < 0.0 || wide_same < 0.1) {
        return vec2<f32>(0.0);
    }
    let layer = i32(frame.places.x);
    let seen = textureSampleLevel(wide_tex, lin_sampler, wide_at, layer, 0.0)[slot];
    let sharp = textureSampleLevel(wide_tex, lin_sampler, wide_at, layer + 1, 0.0)[slot];
    let blurs = (1.0 - seen) / max(sharp, 1e-6);
    // The averages leave a trace of the light beside a full shadow in it.
    let plain = min(seen, 1.0 - seen) < 0.002;
    return vec2<f32>(saturate((seen - 0.002) / 0.996), select(smoothstep(NARROW, 2.0 * NARROW, blurs), 1.0, plain) * smoothstep(0.1, 0.4, wide_same) * (1.0 - raised));
}

// How much of a soft box's light reaches the face `face_light` was told of, for where all four pixels drawn together come by, whether
// `wanted` or not. `flux` is how much of a cosine lobe about `n` the whole panel covers.
fn panel_shadow(light: LightU, world: vec3<f32>, n: vec3<f32>, frag: vec2<f32>, flux: f32, shows: bool) -> f32 {
    let slot = i32(light.info.y);
    let picture = panel_picture(slot);
    // The four pixels drawn together share their looks: where one needs rays of its own, all look.
    let to_middle = 0.5 - vec2<f32>(vec2<i32>(frag) & vec2<i32>(1));
    let lacking = pooled(vec4<f32>(select(0.0, 1.0, picture.y < 1.0)), to_middle).x;
    let wanted = shows && lacking > 0.0;
    // With a picture few pixels come by here, and it says how much more there is to look for.
    let thorough = frame.places.x >= 0.0;
    let off = panel_off(slot, light);
    var p: Panel;
    var looks = vec3<f32>(0.0, -32.0, 0.0);
    if (wanted) {
        p = panel_of(slot, light, world);
        if (p.most > 0.5 && frame.shadows[slot].info.w != SHARP) {
            looks = panel_looks(p, frag);
        }
    }
    // The four pixels share their looks.
    let count = pooled(vec4<f32>(looks, 0.0), to_middle).x;
    var ends = max(looks.yz, looks.yz + 2.0 * to_middle.x * dpdxFine(looks.yz));
    ends = max(ends, ends + 2.0 * to_middle.y * dpdyFine(ends));
    var got = 1.0;
    var blurs = 0.0;
    if (wanted) {
        let sample = frame.shadows[slot].info.w == SHARP;
        if (sample || count > 0.0 || thorough) {
            if (!sample && count >= f32(GLANCES) + 0.99) {
                got = 0.0;
            } else {
                // All of a shadow is looked for where nothing was found: it has no edge there.
                let none = count == 0.0;
                let all = panel_seen(light, n, frag, flux, p, off, select(exp2(-ends.x), 1.0, none), select(min(1.1 * exp2(ends.y), p.most), max(p.most, 1.0), none), select(RAYS, 2, none), tells(light));
                // One look that finds something among all of them says little: a shadow begins there, and doesn't jump in.
                got = select(mix(1.0, (all.x + 1e-20) / (all.y + 1e-20), select(saturate(2.0 * count), 1.0, thorough)), all.x, sample);
            }
            blurs = saturate(0.25 * p.most * p.texel / max(lit_pixel, 1e-12) - 1.0);
        }
    }
    let all = pooled(vec4<f32>(got, 1.0, 0.0, 0.0) * blurs, to_middle);
    return mix(mix(got, all.x / max(all.y, 1e-6), blurs), picture.x, picture.y);
}

// How much of a light of any kind gets there, but of a soft box on a lit surface: `panel_shadow` says that. `bands` for toon.
fn light_shadow(light: LightU, world: vec3<f32>, n: vec3<f32>, frag: vec2<f32>, bands: bool, wanted: bool) -> f32 {
    if (AREA && (!LIT || RESPONDS) && light.info.x == 5.0) {
        let from_panel = panel_light(light, world);
        let seen = panel_shadow(light, world, n, frag, dot(from_panel.xyz, n) * from_panel.w, wanted);
        // Its own far side: bands are drawn there as they are.
        return select(seen, mix(1.0, seen, saturate(4.0 * dot(lit_normal, from_panel.xyz))), bands);
    }
    return pixel_shadow(i32(light.info.y), world, n, frag, bands, wanted);
}

// The same for one pixel by itself, where derivatives aren't allowed.
fn own_light_shadow(light: LightU, world: vec3<f32>, n: vec3<f32>, frag: vec2<f32>, bands: bool) -> f32 {
    let slot = i32(light.info.y);
    if (AREA && light.info.x == 5.0) {
        let from_panel = panel_light(light, world);
        let off = panel_off(slot, light);
        let p = panel_of(slot, light, world);
        var seen = 1.0;
        if (frame.shadows[slot].info.w == SHARP || p.most > 0.5) {
            let all = panel_seen(light, n, frag, dot(from_panel.xyz, n) * from_panel.w, p, off, 1.0, max(p.most, 1.0), LONE_RAYS, true);
            seen = select(1.0, all.x / all.y, all.y > 0.0);
        }
        return select(seen, mix(1.0, seen, saturate(4.0 * dot(lit_normal, from_panel.xyz))), bands);
    }
    return get_shadow(slot, world, n, frag, bands);
}

// ─── A soft box ─────────────────────────────────────────────────────────────
// A rectangle that shines evenly from its front. What a matt surface gets of it is how much of a cosine lobe the rectangle
// covers, which its edges say exactly (Lambert). A highlight is the same after a linear change of space that turns GGX's lobe into
// that cosine lobe (Heitz et al. 2016, "Real-Time Polygonal-Light Shading with Linearly Transformed Cosines"); our own fit of
// it is in `dfg_tex` (`scripts/fit-area-tables.mjs`, which says what the tables hold).

// Off when the scene has no soft box: all of this is compiled out.
override AREA: bool = true;

const TABLES: f32 = 64.0;
const TABLE: f32 = 32.0;
const PLASTIC: f32 = 0.04;

// The share of an edge between two directions, along the edge's normal: its angle over 2π sin(angle).
fn edge(a: vec3<f32>, b: vec3<f32>) -> vec3<f32> {
    let x = dot(a, b);
    let y = abs(x);
    var k = ((((0.00134146 * y - 0.00559713) * y + 0.01339521) * y - 0.03405503) * y + 0.24999689) * inverseSqrt(1.0 + y);
    if (x < 0.0) {
        k = 0.5 * inverseSqrt(max(1.0 - x * x, 1e-7)) - k;
    }
    return cross(b, a) * k;
}

fn flux_of(a: vec3<f32>, b: vec3<f32>, c: vec3<f32>, d: vec3<f32>) -> vec3<f32> {
    return edge(a, b) + edge(b, c) + edge(c, d) + edge(d, a);
}

fn direction_of(v: vec3<f32>) -> vec3<f32> {
    return v * inverseSqrt(max(dot(v, v), 1e-20));
}

fn corner_of(light: LightU, i: u32) -> vec3<f32> {
    let x = select(-1.0, 1.0, i == 0u || i == 3u);
    return light.position.xyz + light.direction.xyz * x + light.ground.xyz * select(-1.0, 1.0, i > 1u);
}

// The rectangle's light at `p` from all over it: how much of what a surface there sees it is, square on, and the way it comes.
// Nothing behind it.
fn panel_light(light: LightU, p: vec3<f32>) -> vec4<f32> {
    let to = light.position.xyz - p;
    if (dot(cross(light.direction.xyz, light.ground.xyz), to) <= 0.0) {
        return vec4<f32>(0.0, 1.0, 0.0, 0.0);
    }
    let a = direction_of(corner_of(light, 0u) - p);
    let b = direction_of(corner_of(light, 1u) - p);
    let c = direction_of(corner_of(light, 2u) - p);
    let d = direction_of(corner_of(light, 3u) - p);
    let sum = edge(a, b) + edge(b, c) + edge(c, d) + edge(d, a);
    let share = length(sum);
    return vec4<f32>(sum / max(share, 1e-20), share);
}

// Whether a surface sees any of the rectangle's front.
fn panel_shows(light: LightU, p: vec3<f32>, n: vec3<f32>) -> bool {
    let middle = light.position.xyz - p;
    let side = light.direction.xyz;
    let top = light.ground.xyz;
    return dot(cross(side, top), middle) > 0.0 && dot(middle, n) + abs(dot(side, n)) + abs(dot(top, n)) > 0.0;
}

// What a surface gets of a rectangle.
struct Shares {
    // The way its light comes, as long as how much of all the surface sees it is, square on. Along the surface's normal that is how
    // much of a cosine lobe about it the rectangle covers.
    flux: vec3<f32>,
    // How much of the highlight's lobe it covers.
    shown: f32,
}

// Around the part of the rectangle that is over the horizon of a surface at `p` it shows to. `lobe` is what makes the highlight a cosine lobe about z,
// whose own horizon cuts it again.
fn shares_of(light: LightU, p: vec3<f32>, n: vec3<f32>, lobe: mat3x3<f32>) -> Shares {
    var out = Shares(vec3<f32>(0.0), 0.0);
    let middle = light.position.xyz - p;
    let a = middle + light.direction.xyz - light.ground.xyz;
    let b = middle - light.direction.xyz - light.ground.xyz;
    let c = middle - light.direction.xyz + light.ground.xyz;
    let d = middle + light.direction.xyz + light.ground.xyz;
    let sa = lobe * a;
    let sb = lobe * b;
    let sc = lobe * c;
    let sd = lobe * d;
    let high = vec4<f32>(dot(a, n), dot(b, n), dot(c, n), dot(d, n));
    let ahead = vec4<f32>(sa.z, sb.z, sc.z, sd.z);
    if (all(high > vec4<f32>(0.0))) {
        // Most often all of it is over the surface, and before or behind the lobe.
        out.flux = flux_of(direction_of(a), direction_of(b), direction_of(c), direction_of(d));
        if (all(ahead <= vec4<f32>(0.0))) {
            return out;
        }
        if (all(ahead > vec4<f32>(0.0))) {
            out.shown = saturate(flux_of(direction_of(sa), direction_of(sb), direction_of(sc), direction_of(sd)).z);
            return out;
        }
    }
    return cut_shares(middle, light.direction.xyz, light.ground.xyz, n, lobe);
}

fn cut_shares(middle: vec3<f32>, side: vec3<f32>, top: vec3<f32>, n: vec3<f32>, lobe: mat3x3<f32>) -> Shares {
    var out = Shares(vec3<f32>(0.0), 0.0);
    var next = middle + side - top;
    var next_high = dot(next, n);
    var up = vec3<f32>(0.0);
    var down = vec3<f32>(0.0);
    var cut = false;
    var lobe_up = vec3<f32>(0.0);
    var lobe_down = vec3<f32>(0.0);
    var lobe_cut = false;
    for (var i = 0; i < 5; i = i + 1) {
        var a = next;
        var b = up;
        if (i == 4) {
            if (!cut) {
                break;
            }
            a = down;
        } else {
            let high = next_high;
            // Around by the left, up, right and down.
            next = middle + side * select(1.0, -1.0, i < 2) + top * select(-1.0, 1.0, i == 1 || i == 2);
            next_high = dot(next, n);
            if (high <= 0.0 && next_high <= 0.0) {
                continue;
            }
            b = next;
            let on = mix(a, b, saturate(high / (high - next_high)));
            if (high <= 0.0) {
                a = on;
                up = on;
                cut = true;
            } else if (next_high <= 0.0) {
                b = on;
                down = on;
                cut = true;
            }
        }
        out.flux = out.flux + edge(direction_of(a), direction_of(b));
        a = lobe * a;
        b = lobe * b;
        if (a.z <= 0.0 && b.z <= 0.0) {
            continue;
        }
        let on = vec3<f32>(mix(a.xy, b.xy, saturate(a.z / (a.z - b.z))), 0.0);
        if (a.z <= 0.0) {
            a = on;
            lobe_up = on;
            lobe_cut = true;
        } else if (b.z <= 0.0) {
            b = on;
            lobe_down = on;
            lobe_cut = true;
        }
        out.shown = out.shown + edge(direction_of(a), direction_of(b)).z;
    }
    if (lobe_cut) {
        out.shown = out.shown + edge(direction_of(lobe_down), direction_of(lobe_up)).z;
    }
    out.shown = saturate(out.shown);
    return out;
}

// A surface's highlight as a lobe: what turns it into a cosine lobe about z, and how much of all light it sends back, with an F0 of 1
// and of `PLASTIC`. Fresnel's part of it lies nearer to the surface at a flat angle, so the lobe is between those of the two, by how
// much each sends: `f0` is the surface's own. `grain` is the way it is brushed and its alpha along that, `roughness` being the one
// across; 0 where it isn't.
struct Lobe {
    space: mat3x3<f32>,
    sent: vec2<f32>,
}

fn lobe_of(n: vec3<f32>, v: vec3<f32>, roughness: f32, f0: f32, grain: vec4<f32>) -> Lobe {
    // As near as a view gets to the surface's own plane where the tables were made.
    let c = clamp(dot(n, v), 0.01, 1.0);
    let s = sqrt(1.0 - c * c);
    var side = v - n * dot(n, v);
    if (dot(side, side) < 1e-10) {
        // From straight above no way is another's.
        side = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(n.x) > 0.7);
        side = side - n * dot(side, n);
    }
    side = normalize(side);
    // A brushed surface's slopes lie in an ellipse. Its shape is that of one as rough as it is along the view, wider or narrower and
    // sheared to the side; and it sends back about what one of its mean slope does.
    let across = cross(n, side);
    var alpha = pow2(roughness);
    var mean = roughness;
    var shear = 0.0;
    var narrow = 1.0;
    if (grain.w > 0.0) {
        let way = vec2<f32>(dot(grain.xyz, side), dot(grain.xyz, across));
        let slopes = vec2<f32>(pow2(grain.w), pow2(alpha));
        let along = dot(slopes, way * way);
        shear = (slopes.x - slopes.y) * way.x * way.y / along;
        narrow = along / (grain.w * alpha);
        alpha = sqrt(along);
        mean = sqrt(sqrt(0.5 * (slopes.x + slopes.y)));
    }
    let high = sqrt(1.0 - c);
    let at = (vec2<f32>(sqrt(alpha), high) * (TABLE - 1.0) + 0.5) / TABLES;
    let next = TABLE / TABLES;
    let sent = textureSampleLevel(dfg_tex, lin_sampler, (vec2<f32>(mean, high) * (TABLE - 1.0) + 0.5) / TABLES + vec2<f32>(0.0, next), 0.0).rg;
    let metal = saturate((f0 - PLASTIC) / (1.0 - PLASTIC));
    let less = (1.0 - metal) * sent.y;
    let fit = mix(textureSampleLevel(dfg_tex, lin_sampler, at, 0.0), textureSampleLevel(dfg_tex, lin_sampler, at + vec2<f32>(next, 0.0), 0.0), less / max(metal * sent.x + less, 1e-6));
    let mirrored = n * c - side * s;
    let third = side * c + n * s;
    let x = third * (fit.x * c) + mirrored * (fit.y * alpha);
    let y = (across * fit.z - x * shear) * narrow;
    let z = (third * fit.w + mirrored * c) * alpha;
    return Lobe(transpose(mat3x3<f32>(x, y, z)), sent);
}

fn highlight_of(n: vec3<f32>, v: vec3<f32>, m: Material) -> Lobe {
    var grain = vec4<f32>(0.0);
    // @maps
    if (LAYERED && feat(G_BRUSHED)) {
        grain = vec4<f32>(g_brushed_t, g_alpha_t);
    }
    // @end
    return lobe_of(n, v, m.roughness, dot(m.specular_blended, vec3<f32>(1.0 / 3.0)), grain);
}

fn sent_by(lobe: Lobe, m: Material) -> vec3<f32> {
    var sent = lobe.sent.y + (m.specular_blended - PLASTIC) * ((lobe.sent.x - lobe.sent.y) / (1.0 - PLASTIC));
    // @maps
    if (LAYERED && feat(G_FILM)) {
        sent = mix(sent, g_film_fresnel * lobe.sent.x, g_film);
    }
    // @end
    return sent;
}

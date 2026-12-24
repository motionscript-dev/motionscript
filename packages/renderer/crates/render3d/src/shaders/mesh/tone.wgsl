// ─── Tone mapping and output (tonemapping_pars_fragment, colorspace) ────────

fn rrt_and_odt_fit(v: vec3<f32>) -> vec3<f32> {
    let a = v * (v + 0.0245786) - 0.000090537;
    let b = v * (0.983729 * v + 0.4329510) + 0.238081;
    return a / b;
}

fn aces_filmic(c0: vec3<f32>, exposure: f32) -> vec3<f32> {
    let input_mat = mat3x3<f32>(
        vec3<f32>(0.59719, 0.07600, 0.02840),
        vec3<f32>(0.35458, 0.90834, 0.13383),
        vec3<f32>(0.04823, 0.01566, 0.83777),
    );
    let output_mat = mat3x3<f32>(
        vec3<f32>(1.60475, -0.10208, -0.00327),
        vec3<f32>(-0.53108, 1.10813, -0.07276),
        vec3<f32>(-0.07367, -0.00605, 1.07602),
    );
    var c = c0 * (exposure / 0.6);
    c = input_mat * c;
    c = rrt_and_odt_fit(c);
    c = output_mat * c;
    return saturate(c);
}

// AgX's curve, on stops from middle grey: that comes out as it is, half of a white card's light three quarters of the
// page's white and the card itself nine tenths, so paper is white with room for a highlight over it. Three stops over the
// card is all white, ten under it black.
const AGX_GREY: f32 = 0.465;
const AGX_SLOPE: f32 = 0.19;
// What each end bends towards, so that it lands on 1 and 0 there.
const AGX_SHOULDER: f32 = 0.5401;
const AGX_TOE: f32 = 0.5965;

fn agx_contrast(stops: vec3<f32>) -> vec3<f32> {
    let up = AGX_SLOPE * max(stops, vec3<f32>(0.0)) / AGX_SHOULDER;
    let down = AGX_SLOPE * max(-stops, vec3<f32>(0.0)) / AGX_TOE;
    let light = up / pow(1.0 + pow(up, vec3<f32>(5.0)), vec3<f32>(0.2));
    let dark = down / pow(1.0 + pow(down, vec3<f32>(1.2)), vec3<f32>(1.0 / 1.2));
    return AGX_GREY + AGX_SHOULDER * light - AGX_TOE * dark;
}

fn agx(c0: vec3<f32>, exposure: f32) -> vec3<f32> {
    let rec2020_to_srgb = mat3x3<f32>(
        vec3<f32>(1.6605, -0.1246, -0.0182),
        vec3<f32>(-0.5876, 1.1329, -0.1006),
        vec3<f32>(-0.0728, -0.0083, 1.1187),
    );
    let srgb_to_rec2020 = mat3x3<f32>(
        vec3<f32>(0.6274, 0.0691, 0.0164),
        vec3<f32>(0.3293, 0.9195, 0.0880),
        vec3<f32>(0.0433, 0.0113, 0.8956),
    );
    let inset = mat3x3<f32>(
        vec3<f32>(0.856627153315983, 0.137318972929847, 0.11189821299995),
        vec3<f32>(0.0951212405381588, 0.761241990602591, 0.0767994186031903),
        vec3<f32>(0.0482516061458583, 0.101439036467562, 0.811302368396859),
    );
    let outset = mat3x3<f32>(
        vec3<f32>(1.1271005818144368, -0.1413297634984383, -0.14132976349843826),
        vec3<f32>(-0.11060664309660323, 1.157823702216272, -0.11060664309660294),
        vec3<f32>(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405),
    );
    var c = c0 * exposure;
    c = srgb_to_rec2020 * c;
    c = inset * c;
    c = max(c, vec3<f32>(1e-10));
    c = agx_contrast(clamp(log2(c / 0.18), vec3<f32>(-7.526), vec3<f32>(5.474)));
    c = outset * c;
    c = pow(max(vec3<f32>(0.0), c), vec3<f32>(2.2));
    c = rec2020_to_srgb * c;
    return clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
}

// Colours as written, but for what is over `START` of the page's white: that rolls off to it, and pales as it does, whatever
// its hue. After Khronos' PBR Neutral, which takes more off for the sheen of a gloss than what is matt has of it.
const START: f32 = 0.8;
const SHEEN: f32 = 0.02;
// How fast it pales with what is taken off it, and with the square of that: a hot light has a white middle.
const PALE: vec2<f32> = vec2<f32>(0.2, 0.15);

fn neutral(c0: vec3<f32>, exposure: f32) -> vec3<f32> {
    var c = max(c0 * exposure, vec3<f32>(0.0));
    let least = min(c.r, min(c.g, c.b));
    c = c - select(SHEEN, least - least * least / (4.0 * SHEEN), least < 2.0 * SHEEN);
    let peak = max(c.r, max(c.g, c.b));
    if (peak < START) {
        return c;
    }
    let room = 1.0 - START;
    let rolled = 1.0 - room * room / (peak + room - START);
    let over = peak - rolled;
    let pale = 1.0 - 1.0 / (1.0 + over * (PALE.x + PALE.y * over));
    return mix(c * (rolled / peak), vec3<f32>(rolled), pale);
}

fn tone_map(c: vec3<f32>) -> vec3<f32> {
    let mapping = u32(frame.tone.x);
    let e = frame.tone.y;
    switch mapping {
        case 1u: { return saturate(e * c); }
        case 2u: {
            let x = c * e;
            return saturate(x / (vec3<f32>(1.0) + x));
        }
        case 3u: {
            let x = max(vec3<f32>(0.0), c * e - 0.004);
            return pow((x * (6.2 * x + 0.5)) / (x * (6.2 * x + 1.7) + 0.06), vec3<f32>(2.2));
        }
        case 4u: { return aces_filmic(c, e); }
        case 5u: { return agx(c, e); }
        case 6u: { return neutral(c, e); }
        default: { return c; }
    }
}

fn srgb_eotf(c: vec3<f32>) -> vec3<f32> {
    return select(pow((c + 0.055) / 1.055, vec3<f32>(2.4)), c / 12.92, c <= vec3<f32>(0.04045));
}

fn srgb_oetf(c: vec3<f32>) -> vec3<f32> {
    let hi = pow(c, vec3<f32>(0.41666)) * 1.055 - vec3<f32>(0.055);
    let lo = c * 12.92;
    return select(hi, lo, c <= vec3<f32>(0.0031308));
}

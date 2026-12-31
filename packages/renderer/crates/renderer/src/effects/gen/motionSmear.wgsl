// Generated from web/src/effects/motionSmear.ts by scripts/gen-effect-params.mjs. Do not edit.
const PARAM_STEP: u32 = 0u;
fn param_step(i: u32) -> vec3f { return vec3f(param(PARAM_STEP + i * 3u), param(PARAM_STEP + i * 3u + 1u), param(PARAM_STEP + i * 3u + 2u)); }
const PARAM_START: u32 = 9u;
fn param_start(i: u32) -> vec3f { return vec3f(param(PARAM_START + i * 3u), param(PARAM_START + i * 3u + 1u), param(PARAM_START + i * 3u + 2u)); }
fn param_taps() -> f32 { return param(18u); }
const PARAM_BACK: u32 = 19u;
fn param_back(i: u32) -> vec3f { return vec3f(param(PARAM_BACK + i * 3u), param(PARAM_BACK + i * 3u + 1u), param(PARAM_BACK + i * 3u + 2u)); }

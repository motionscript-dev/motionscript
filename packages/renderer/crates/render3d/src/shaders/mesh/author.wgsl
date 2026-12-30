// ─── An author's parts ──────────────────────────────────────────────────────
// What a script says in place of a step of ours. Each stands for nothing here: a program that has it puts it in its place
// (`parts.rs`), and turns on its switch.

// It says what the surface sends back of each light (`fn respond`), and of all that comes from around it (`fn bounce`).
override RESPONDS: bool;
override BOUNCES: bool;
// Beside those two: of all light at once (`fn lighting`).
override RELIT: bool;

// Some light of the scene is an author's (`fn light`), and what some shadow looks like (`fn shadow`).
override SHINES: bool;
override SHADES: bool;

// Where something else is asked of the same fragment: so far off, in the world, on the mesh, in its uvs and in how it faces.
struct Shift {
    world: vec3<f32>,
    local: vec3<f32>,
    uv: vec2<f32>,
    normal: vec3<f32>,
};

// Keeps what the others are asked about: the place, and what the surface is there.
fn author_here(in: VsOut, face: vec3<f32>, n: vec3<f32>, diffuse: vec4<f32>, roughness: f32, metalness: f32, emission: vec3<f32>, front: bool) {}

// What the surface sends back of one light, `seen` of which gets there.
fn author_respond(light: Incident, seen: f32) -> vec3<f32> {
    return vec3<f32>(0.0);
}

// The same of the light from all around it, `light` being what a white matt surface sends back.
fn author_bounce(light: vec3<f32>) -> vec3<f32> {
    return vec3<f32>(0.0);
}

// Of all light at once.
fn author_lighting(around: vec3<f32>) -> vec3<f32> {
    return vec3<f32>(0.0);
}

// What `light` gives at `p`, `ours` being what a plain one like it does.
fn author_light(light: LightU, p: vec3<f32>, ours: Incident) -> Incident {
    return ours;
}

// What is left of it there, `seen` of which nothing is in the way of.
fn author_shadow(light: LightU, p: vec3<f32>, frag: vec2<f32>, seen: f32) -> vec3<f32> {
    return vec3<f32>(seen);
}

// How much of a layer its author's mask leaves, 0 to 1, `by` from a fragment that faces `n`; `kinds.zw` say which mask that is.
fn author_mask(kinds: vec4<f32>, in: VsOut, n: vec3<f32>, front: bool, by: Shift) -> f32 {
    return 0.0;
}

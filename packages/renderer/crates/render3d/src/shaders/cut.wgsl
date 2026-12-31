// What picks clusters goes by, on the copies (`stands.wgsl`) and then on what each has (`clusters.wgsl`).

struct CutU {
    // what the view is drawn with
    view_proj: mat4x4<f32>,
    // the planes around it, which is on the positive side of them
    sides: array<vec4<f32>, 5>,
    // what all of the mesh is inside
    sphere: vec4<f32>,
    eye: vec3<f32>,
    // pixels a length of one takes up at a distance of one, or anywhere in an orthographic view
    scale: f32,
    // the largest error drawn
    pixels: f32,
    across: u32,
    clusters: u32,
    // where in `mesh` they begin
    groups_at: u32,
    triangles_at: u32,
    // how far its shader may move a vertex, as the mesh counts, and how far wind may
    moved: f32,
    swayed: f32,
    // what a bend of the mesh adds to an error (`ms_clusters::pack::Bend`)
    stretch: f32,
    bent: f32,
    // the determinant's sign of a copy whose front is seen, 0 where its back is drawn too
    front: f32,
    // how many 64s of copies are looked at
    blocks: u32,
    pad0: u32,
};

struct Place {
    // the first three rows of its matrix
    x: vec4<f32>,
    y: vec4<f32>,
    z: vec4<f32>,
    // the eye as the mesh has it
    eye: vec3<f32>,
    // its longest axis
    size: f32,
    instance: u32,
    // what faces away from the eye isn't drawn
    one_sided: u32,
    // of what is looked at of it, how much, and how much comes before it in its 64 copies
    count: u32,
    before: u32,
};

const ACROSS = 32768u;
const BLOCK = 256u;

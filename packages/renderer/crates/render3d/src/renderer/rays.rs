//! What rays go through: a tree of triangles for each mesh and one over the things in the scene, in one storage buffer
//! (`mesh/trace.wgsl`). A mesh's part is made once and kept; where things stand is written for each frame.

use super::*;
use super::draws::Placed;
use super::scene_passes::How;
use super::stood::{Cut, Moved, Top, Work, Worked, laid_out};
use crate::tree::{Box3, LEAF, Node, Tree};

/// A hit pass' tiles, by their corners (`vs_hit`).
pub(super) const CORNERS: [Option<wgpu::VertexBufferLayout<'static>>; 1] =
    [Some(wgpu::VertexBufferLayout { array_stride: 4, step_mode: wgpu::VertexStepMode::Vertex, attributes: &[wgpu::VertexAttribute { format: wgpu::VertexFormat::Uint32, offset: 0, shader_location: 0 }] })];

/// `COPY_WORDS` in mesh/trace.wgsl.
const COPY_WORDS: usize = 14;
type V4 = [f32; 4];
type MeshKey = (u64, (u32, u32));

/// `RAY_MIRRORED` and the next in mesh/trace.wgsl.
const MIRRORED: u32 = 1;
const NO_FRONT: u32 = 2;
const NO_BACK: u32 = 4;
const CLOSED: u32 = 8;
const CUT: u32 = 16;
const CELLS_FROM: u32 = 8;
const BENDS: u32 = 32;
const FLAT: u32 = 64;

/// A mesh's triangles for rays, all places in vec4s from the first of its own.
struct RayMesh {
    words: Vec<V4>,
    at: u32,
    triangles: u32,
    vertices: u32,
    colors: u32,
    /// Its nodes from the last to the first (`tree::rows`): where they are listed, and how many are in each row.
    list: u32,
    rows: Vec<u32>,
    /// How many triangles.
    count: u32,
    bounds: Box3,
    used: u64,
}

#[derive(Default)]
pub(super) struct World {
    meshes: HashMap<MeshKey, RayMesh>,
    /// The buffer, how many vec4s of it are for what each frame writes, and how many are taken.
    buffer: Option<(wgpu::Buffer, usize, usize)>,
    words: Vec<V4>,
    pub(super) worked: Worked,
    /// Some of what they meet lets light through.
    pub(super) through: bool,
}

fn ids(v: [u32; 4]) -> V4 {
    v.map(f32::from_bits)
}

impl RayMesh {
    fn new(m: &MeshData, range: (u32, u32)) -> RayMesh {
        let indices: Vec<u32> = m.indices.clone().unwrap_or_else(|| (0..m.vertex_count()).collect());
        let end = (range.0 + range.1).min(indices.len() as u32);
        let all: Vec<[u32; 3]> = indices[range.0.min(end) as usize..end as usize].chunks_exact(3).map(|t| [t[0], t[1], t[2]]).collect();
        let p = |i: u32| Vec3::from(m.positions[i as usize]);
        let boxes: Vec<Box3> = all.iter().map(|t| { let [a, b, c] = t.map(p); (a.min(b).min(c), a.max(b).max(c)) }).collect();
        let tree = Tree::build(&boxes, 4);
        let bounds = boxes.iter().copied().reduce(|a, b| (a.0.min(b.0), a.1.max(b.1))).unwrap_or_default();
        let mut words: Vec<V4> = bytemuck::cast_slice::<Node, V4>(&tree.nodes).to_vec();
        let triangles = words.len() as u32;
        for i in &tree.order {
            words.extend(all[*i as usize].map(|i| { let q = p(i); [q.x, q.y, q.z, f32::from_bits(i)] }));
        }
        let vertices = words.len() as u32;
        for i in 0..m.positions.len() {
            let (q, n, uv) = (m.positions[i], m.normals.get(i).copied().unwrap_or_default(), m.uvs.get(i).copied().unwrap_or_default());
            words.extend([[q[0], q[1], q[2], n[0]], [n[1], n[2], uv[0], uv[1]]]);
        }
        let colors = words.len() as u32;
        words.extend((0..m.positions.len()).map(|i| m.colors.as_ref().map_or([1.0, 1.0, 1.0, 0.0], |c| [c[i][0], c[i][1], c[i][2], 0.0])));
        let list = words.len() as u32;
        let (listed, rows) = crate::tree::rows(&tree.nodes);
        words.extend(listed.chunks(4).map(|c| ids(std::array::from_fn(|i| c.get(i).copied().unwrap_or(0)))));
        RayMesh { words, at: 0, triangles, vertices, colors, list, rows, count: all.len() as u32, bounds, used: 0 }
    }

    fn vertex_count(&self) -> u32 {
        (self.colors - self.vertices) / 2
    }
}

/// What rays go through where there is nothing.
pub(super) fn empty_world(device: &wgpu::Device, queue: &wgpu::Queue) -> wgpu::Buffer {
    let mut words = vec![ids([1, 0, u32::MAX, 0])];
    words.extend_from_slice(bytemuck::cast_slice::<Node, V4>(&Tree::build(&[], 1).nodes));
    init_buffer(device, queue, "r3d-no-world", bytemuck::cast_slice(&words), wgpu::BufferUsages::STORAGE)
}

/// One copy of something rays meet.
struct Copy {
    mesh: MeshKey,
    model: Mat4,
    instance: InstanceU,
    item: u32,
    ii: u32,
    flags: u32,
    /// Where its own tree and triangles are, if what moves it gave it one.
    own: Option<[u32; 2]>,
    /// `ray_more` in mesh/trace.wgsl.
    more: [u32; 4],
    /// `ray_glass` there.
    glass: V4,
}

/// Something rays meet, and which of the copies are its.
struct Raised<'a> {
    it: &'a Item,
    mesh: MeshKey,
    copies: std::ops::Range<usize>,
    /// By instance, where one is among the copies.
    placed: Vec<Option<usize>>,
    moved: bool,
    cut: Option<Cut>,
}

/// The powers of two nearest to how long the axes of `model` are, a byte each: spots are laid out in them, so that what is
/// scaled keeps its own.
fn steps(model: &Mat4) -> u32 {
    let of = |v: Vec4| (v.truncate().length().max(1e-30).log2().round().clamp(-100.0, 100.0) + 128.0) as u32;
    of(model.x_axis) | of(model.y_axis) << 8 | of(model.z_axis) << 16
}

/// As many vec4s as so many words take.
fn vec4s(words: usize) -> u32 {
    words.div_ceil(4) as u32
}

/// What light goes by inside of it (`ray_glass` in mesh/trace.wgsl), if it is glass with a thickness and an inside: that bends light.
fn glass_of(u: &DrawU, closed: bool) -> Option<V4> {
    let [_, _, amount, thickness] = u.layer0;
    let depth = if u.layer1[1] > 0.0 { u.layer1[1] } else { thickness };
    // The last byte keeps it a number, which a GPU hands on as it is.
    let tint = |c: [f32; 4]| {
        let [r, g, b, _] = c.map(|v| (v.clamp(0.0, 1.0).sqrt() * 255.0).round() as u8);
        f32::from_bits(u32::from_le_bytes([r, g, b, 0x3f]))
    };
    (closed && amount >= 0.5 && thickness > 0.0).then(|| [u.layer1[0].max(1.0), 1.0 / depth, tint(u.layer2), tint(u.color)])
}

impl Item {
    /// Whether rays meet it.
    pub(super) fn met(&self) -> bool {
        self.solid && !self.faces_eye && (self.mesh.is_none() || self.thickened) && self.field.is_none() && self.placed.is_some() && !self.pipe.lines && self.pipe.shape.gpu.is_none()
    }

    /// Whether they see it, where light goes through it. One that only darkens what is behind it they don't.
    pub(super) fn met_through(&self) -> bool {
        self.met() && self.pipe.blend < 3
    }

    /// Whether rays find what is behind it, where they find what surfaces reflect.
    pub(super) fn bends(&self) -> bool {
        self.pipe.glassy && self.pipe.lit && self.pipe.blend == 1 && self.met_through() && self.mirror.is_none() && self.uses & (user_programs::USES_COLOR | user_programs::USES_DEPTH) == 0
    }

    fn does(&self, what: u32) -> bool {
        self.own && self.uses & what != 0
    }
}

impl World {
    pub(super) fn buffer(&self) -> Option<&wgpu::Buffer> {
        self.buffer.as_ref().map(|b| &b.0)
    }

    /// Where a mesh's tree is in it, its triangles, and the list of its nodes.
    pub(super) fn lies(&self, mesh: &MeshKey) -> (u32, u32, u32) {
        let m = &self.meshes[mesh];
        (m.at, m.at + m.triangles, m.at + m.list)
    }

    pub(super) fn destroy(&mut self) {
        self.buffer.take().iter().for_each(|b| b.0.destroy());
        self.meshes.clear();
        self.worked.destroy();
        self.through = false;
    }
}

impl Renderer3D {
    /// Writes what rays go through this frame, and says what the GPU has yet to write of it (`stand_world`). False where it has no
    /// room for it.
    /// `looks`: with what a script's rays are told of what they meet (`ray_look`).
    pub(super) fn raise_world(&mut self, world: &mut World, draws: &mut Draws, scene: &Scene, placed: &[Placed], looks: bool) -> bool {
        let mut copies: Vec<Copy> = Vec::new();
        let mut fresh = Vec::new();
        let mut all: Vec<Raised> = Vec::new();
        let opaque = draws.opaque.iter().filter(|it| it.met()).map(|it| (it, false));
        let through = draws.readers.iter().chain(&draws.transparent).filter(|it| it.met_through()).map(|it| (it, true));
        let mut solid = 0;
        for (it, through) in opaque.chain(through) {
            let at = it.placed.unwrap();
            let d = &scene.draws[placed[at].draw];
            let key = (it.geom, it.range);
            let mesh = world.meshes.entry(key).or_insert_with(|| {
                fresh.push(key);
                let build = |desc: &GeometryDesc, triangles| {
                    let def = if let GeometryDesc::Ref(id) = desc { self.defs.get(id) } else { None };
                    Self::build_mesh(def.unwrap_or(desc), triangles)
                };
                let mesh = match &d.geometry {
                    GeometryDesc::Line { source, line } => line.mesh(&build(source, false)),
                    own => build(own, true),
                };
                RayMesh::new(&if d.pushed() { mesh.pushed() } else { mesh }, it.range)
            });
            mesh.used = self.frame_no;
            let closed = self.geoms[&it.geom].closed.unwrap_or(false);
            let culled = match (it.pipe.cull, closed && !through) {
                (cull, false) => [0, NO_BACK, NO_FRONT][cull as usize],
                (_, true) => CLOSED,
            };
            let u = &draws.uniforms[it.uniform as usize];
            let glass = glass_of(u, through && closed && it.pipe.glassy);
            let culled = culled | if glass.is_some() { BENDS } else { 0 } | if through && u.unit[3] == 0.0 { FLAT } else { 0 };
            let from = copies.len();
            let mut which = Vec::with_capacity(placed[at].instances.len());
            let colors = self.colors_of(d);
            for (k, m) in placed[at].instances.iter().enumerate() {
                let determinant = Mat3::from_mat4(*m).determinant();
                // Squeezed flat, it has no space of its own for a ray to go through.
                let stands = determinant.is_finite() && determinant != 0.0;
                which.push(stands.then_some(copies.len()));
                if !stands {
                    continue;
                }
                let color = colors.get(k).copied().unwrap_or(Vec3::ONE);
                let flags = culled | if (determinant < 0.0) != it.pipe.cw { MIRRORED } else { 0 };
                copies.push(Copy { mesh: key, model: *m, instance: lists::instance(k, m, color), item: it.uniform, ii: it.first_instance + k as u32, flags, own: None, more: [0; 4], glass: glass.unwrap_or_default() });
            }
            let cuts = (it.pipe.cuts || it.does(user_programs::DISCARDS)) && copies.len() > from && mesh.count > 0;
            all.push(Raised {
                it,
                mesh: key,
                copies: from..copies.len(),
                placed: which,
                moved: (it.pipe.moved || it.does(user_programs::HAS_VERTEX)) && mesh.count > 0,
                cut: cuts.then(|| Cut::new(it.own, mesh.count, from as u32..copies.len() as u32)),
            });
            if !through {
                solid = copies.len();
            }
        }

        // One tree over what is solid, one over the rest, in this order.
        let boxes: Vec<Box3> = copies.iter().map(|c| casters::boxed(world.meshes[&c.mesh].bounds, &c.model)).collect();
        let trees = [Tree::build(&boxes[..solid], 1), Tree::build(&boxes[solid..], 1)];
        world.through = copies.len() > solid;
        let order: Vec<usize> = trees[0].order.iter().map(|i| *i as usize).chain(trees[1].order.iter().map(|i| *i as usize + solid)).collect();
        let mut slots = vec![0u32; copies.len()];
        order.iter().zip(0..).for_each(|(i, at)| slots[*i] = at);

        // What the GPU writes comes last. Lists first, that this does.
        let moves = all.iter().any(|r| r.moved);
        let worked = &mut world.worked;
        worked.works.clear();
        worked.tops.clear();
        worked.texels = 0;
        let mut at = (1 + copies.len() * COPY_WORDS + copies.len() - solid + if looks { solid * 2 } else { 0 }) as u32;
        let roots = trees.each_ref().map(|t| { let from = at; at += t.nodes.len() as u32 * 4; from });
        let mut lists: Vec<Vec<u32>> = Vec::new();
        let mut listed = |list: Vec<u32>, at: &mut u32| { let from = *at; *at += vec4s(list.len()); lists.push(list); from };
        if moves {
            for (tree, nodes) in trees.iter().zip(roots) {
                let (list, rows) = crate::tree::rows(&tree.nodes);
                worked.tops.push(Top { nodes, list: listed(list, &mut at), rows });
            }
        }
        let places: Vec<u32> = all.iter().map(|r| if r.moved { listed(r.placed.iter().map(|c| c.map_or(u32::MAX, |c| slots[c])).collect(), &mut at) } else { 0 }).collect();
        let written = at;
        let mut cuts: Vec<&mut Cut> = all.iter_mut().filter_map(|r| r.cut.as_mut()).collect();
        if !laid_out(&mut cuts, 8192.min(self.device.limits().max_texture_dimension_2d)) {
            self.issues.push("`rays`: too many triangles are cut away to look at each, so rays meet them whole".into());
            all.iter_mut().for_each(|r| r.cut = None);
        }
        let mut works = Vec::new();
        let mut rayed = Vec::new();
        for (r, places) in all.iter_mut().zip(places) {
            let mesh = &world.meshes[&r.mesh];
            let mut work = Work { uniform: r.it.uniform, moved: None, cut: None, copied: Vec::new() };
            if r.moved {
                let (nodes, vertices) = (mesh.triangles, mesh.vertex_count());
                let each = nodes + mesh.count * 3;
                for (k, c) in r.placed.iter().enumerate() {
                    if let Some(c) = c {
                        copies[*c].own = Some([at + k as u32 * each, at + k as u32 * each + nodes]);
                    }
                }
                work.moved = Some(Moved { texel: worked.texels, vertices, triangles: mesh.count, mesh: r.mesh, rows: mesh.rows.clone(), slots: places });
                rayed.push((r.it.uniform, [worked.texels.wrapping_sub(r.it.first_instance.wrapping_mul(vertices)), vertices]));
                at += each * r.it.instances;
                worked.texels += vertices * r.it.instances;
            }
            let felt = r.it.folds.and_then(|k| self.felt[&k].buf.as_ref());
            for (which, from) in [(1, felt), (2, r.it.laid.as_ref()), (3, r.it.inner.as_ref())] {
                if let Some(from) = from {
                    copies[r.copies.clone()].iter_mut().for_each(|c| c.more[which] = at);
                    work.copied.push((from.clone(), at));
                    at += vec4s(from.size() as usize / 4);
                }
            }
            if let Some(mut cut) = r.cut.take() {
                cut.bits = at;
                at += cut.room();
                for (k, c) in copies[r.copies.clone()].iter_mut().enumerate() {
                    c.flags |= CUT | cut.side.trailing_zeros() << CELLS_FROM;
                    c.more[0] = cut.bits + if cut.copies.len() > 1 { k as u32 * cut.room_each() } else { 0 };
                }
                cut.copies.iter_mut().for_each(|c| *c = slots[*c as usize]);
                work.cut = Some(cut);
            }
            if work.moved.is_some() || work.cut.is_some() || !work.copied.is_empty() {
                works.push(work);
            }
        }
        world.worked.works = works;
        if world.worked.texels > 0 && world.worked.stood_rows() > self.device.limits().max_texture_dimension_2d || !self.make_room(world, at as usize, &fresh) {
            return false;
        }
        world.worked.make_room(&self.device);
        let rows = world.worked.stood_rows();

        let words = &mut world.words;
        words.clear();
        words.push(ids([roots[0], copies.len() as u32, if world.through { roots[1] } else { u32::MAX }, solid as u32]));
        for i in &order {
            let c = &copies[*i];
            let m = &world.meshes[&c.mesh];
            let back = c.model.inverse().transpose();
            words.extend([back.x_axis.to_array(), back.y_axis.to_array(), back.z_axis.to_array()]);
            let [nodes, triangles] = c.own.unwrap_or([m.at, m.at + m.triangles]);
            words.push(ids([nodes, triangles, m.at + m.vertices, m.at + m.colors]));
            words.push(ids([c.item, c.ii, c.flags, steps(&c.model)]));
            words.push(ids(c.more));
            words.extend_from_slice(bytemuck::cast_slice::<InstanceU, V4>(&[c.instance]));
        }
        words.extend(order[solid..].iter().map(|i| copies[*i].glass));
        if looks {
            words.extend(order[..solid].iter().flat_map(|i| {
                let (c, u) = (&copies[*i], &draws.uniforms[copies[*i].item as usize]);
                let [r, g, b] = std::array::from_fn(|k| u.color[k] * c.instance.color[k]);
                [[r, g, b, (u.flags[0] & F_VERTEX_COLORS) as f32], u.emissive]
            }));
        }
        for (tree, before) in trees.iter().zip([0, solid as u32]) {
            words.extend(tree.nodes.iter().flat_map(|n| {
                let moved = |child: u32| if child & LEAF != 0 { child + before } else { child };
                bytemuck::cast::<Node, [V4; 4]>(Node { child0: moved(n.child0), child1: moved(n.child1), ..*n })
            }));
        }
        for list in &lists {
            words.extend(list.chunks(4).map(|c| ids(std::array::from_fn(|i| c.get(i).copied().unwrap_or(0)))));
        }
        debug_assert_eq!(words.len(), written as usize);
        self.queue.write_buffer(&world.buffer.as_ref().unwrap().0, 0, bytemuck::cast_slice(words));
        for (uniform, [texel, vertices]) in rayed {
            draws.uniforms[uniform as usize].ray = [uniform, texel, vertices, rows];
        }
        true
    }

    /// Binds what shades `it` where rays met it, or says where it is cut away. False where nothing can.
    pub(super) fn bind_hit(&self, pass: &mut wgpu::RenderPass, f: &Frame, it: &Item, into: Into) -> bool {
        let key = PipeKey { blend: it.pipe.blend, ..f.key(it, How { into: Into::Scene, flip: false }, false) }.hit(into);
        let user = it.shader(into);
        let pipeline = match user {
            Some(u) => f.users[u].as_ref().and_then(|d| self.user_pipe(&d.program, Stage::Draw(key))),
            None => self.pipe(Program::Draw(key)),
        };
        let Some(pipeline) = pipeline else { return false };
        pass.set_pipeline(&pipeline);
        self.bind_look(pass, f, it, user, key);
        self.bind_draw(pass, it, it.uniform);
        true
    }

    /// Room for `moving` vec4s of what the frame writes and for every mesh, the `fresh` ones among them.
    fn make_room(&self, world: &mut World, moving: usize, fresh: &[MeshKey]) -> bool {
        let new: usize = fresh.iter().map(|k| world.meshes[k].words.len()).sum();
        let write = |buffer: &wgpu::Buffer, m: &RayMesh| self.queue.write_buffer(buffer, m.at as u64 * 16, bytemuck::cast_slice(&m.words));
        if let Some((buffer, room, taken)) = &mut world.buffer
            && moving <= *room
            && (*taken + new) as u64 * 16 <= buffer.size()
        {
            for k in fresh {
                let m = world.meshes.get_mut(k).unwrap();
                m.at = *taken as u32;
                *taken += m.words.len();
                write(buffer, m);
            }
            return true;
        }
        // The meshes of a few frames ago may be back in the next.
        let now = self.frame_no;
        world.meshes.retain(|_, m| m.used + 60 > now);
        let room = moving.next_power_of_two().max(1024);
        let taken = room + world.meshes.values().map(|m| m.words.len()).sum::<usize>();
        let limits = self.device.limits();
        let most = limits.max_storage_buffer_binding_size.min(limits.max_buffer_size) / 16;
        if taken as u64 > most {
            world.destroy();
            return false;
        }
        let size = (taken as u64 + taken as u64 / 4).min(most) * 16;
        let buffer = buffer(&self.device, "r3d-ray-world", size, wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST);
        let mut at = room;
        for m in world.meshes.values_mut() {
            m.at = at as u32;
            at += m.words.len();
            write(&buffer, m);
        }
        world.buffer.replace((buffer, room, taken)).iter().for_each(|b| b.0.destroy());
        true
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_compute_pass_can_follow_a_ray() {
        let source = concat!(
            include_str!("../shaders/mesh/trace.wgsl"),
            "@group(0) @binding(0) var<storage, read> ray_world: array<vec4<f32>>;\n@group(0) @binding(1) var<storage, read_write> met: array<u32>;\n\
             @compute @workgroup_size(1) fn main() { let m = meet(vec3<f32>(0.0), unpacked_way(packed_way(vec3<f32>(0.0, 0.0, 1.0))), 1e9); met[0] = m.triangle + m.copy; }\n",
        );
        crate::programs::validated(source);
    }
}

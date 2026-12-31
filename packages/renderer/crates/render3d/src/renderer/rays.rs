//! What rays go through: a tree of triangles for each mesh and one over the things in the scene, in one storage buffer
//! (`mesh/trace.wgsl`). A mesh's part is made once and kept; where things stand is written for each frame.

use super::*;
use super::draws::Placed;
use super::scene_passes::How;
use crate::tree::{Box3, Node, Tree};

/// A hit pass' tiles, by their corners (`vs_hit`).
pub(super) const CORNERS: [Option<wgpu::VertexBufferLayout<'static>>; 1] =
    [Some(wgpu::VertexBufferLayout { array_stride: 4, step_mode: wgpu::VertexStepMode::Vertex, attributes: &[wgpu::VertexAttribute { format: wgpu::VertexFormat::Uint32, offset: 0, shader_location: 0 }] })];

/// `COPY_WORDS` in mesh/trace.wgsl.
const COPY_WORDS: usize = 13;
type V4 = [f32; 4];
type MeshKey = (u64, (u32, u32));

/// `RAY_MIRRORED` and the next in mesh/trace.wgsl.
const MIRRORED: u32 = 1;
const NO_FRONT: u32 = 2;
const NO_BACK: u32 = 4;
const CLOSED: u32 = 8;

/// A mesh's triangles for rays, all places in vec4s from the first of its own.
struct RayMesh {
    words: Vec<V4>,
    at: u32,
    triangles: u32,
    vertices: u32,
    colors: u32,
    bounds: Box3,
    used: u64,
}

#[derive(Default)]
pub(super) struct World {
    meshes: HashMap<MeshKey, RayMesh>,
    /// The buffer, how many vec4s of it are for what each frame writes, and how many are taken.
    buffer: Option<(wgpu::Buffer, usize, usize)>,
    words: Vec<V4>,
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
        RayMesh { words, at: 0, triangles, vertices, colors, bounds, used: 0 }
    }
}

/// One copy of something rays meet.
struct Copy {
    mesh: MeshKey,
    model: Mat4,
    instance: InstanceU,
    item: u32,
    ii: u32,
    flags: u32,
}

/// The powers of two nearest to how long the axes of `model` are, a byte each: spots are laid out in them, so that what is
/// scaled keeps its own.
fn steps(model: &Mat4) -> u32 {
    let of = |v: Vec4| (v.truncate().length().max(1e-30).log2().round().clamp(-100.0, 100.0) + 128.0) as u32;
    of(model.x_axis) | of(model.y_axis) << 8 | of(model.z_axis) << 16
}

impl Item {
    /// Whether rays meet it.
    pub(super) fn met(&self) -> bool {
        self.solid && self.mesh.is_none() && self.field.is_none() && self.placed.is_some() && !self.pipe.lines && self.pipe.shape.gpu.is_none()
    }
}

impl World {
    pub(super) fn buffer(&self) -> Option<&wgpu::Buffer> {
        self.buffer.as_ref().map(|b| &b.0)
    }

    pub(super) fn destroy(&mut self) {
        self.buffer.take().iter().for_each(|b| b.0.destroy());
        self.meshes.clear();
    }
}

impl Renderer3D {
    /// Writes what rays go through this frame. False where the GPU has no room for it.
    pub(super) fn raise_world(&self, world: &mut World, draws: &Draws, scene: &Scene, placed: &[Placed]) -> bool {
        let mut copies: Vec<Copy> = Vec::new();
        let mut fresh = Vec::new();
        for it in draws.opaque.iter().filter(|it| it.met()) {
            let at = it.placed.unwrap();
            let d = &scene.draws[placed[at].draw];
            let key = (it.geom, it.range);
            let mesh = world.meshes.entry(key).or_insert_with(|| {
                fresh.push(key);
                let desc = match &d.geometry {
                    GeometryDesc::Ref(id) => self.defs.get(id).unwrap_or(&d.geometry),
                    own => own,
                };
                RayMesh::new(&Self::build_mesh(desc, true), it.range)
            });
            mesh.used = self.frame_no;
            let culled = match (it.pipe.cull, self.geoms[&it.geom].closed) {
                (cull, false) => [0, NO_BACK, NO_FRONT][cull as usize],
                (_, true) => CLOSED,
            };
            for (k, m) in placed[at].instances.iter().enumerate() {
                let determinant = Mat3::from_mat4(*m).determinant();
                // Squeezed flat, it has no space of its own for a ray to go through.
                if !(determinant.is_finite() && determinant != 0.0) {
                    continue;
                }
                let color = d.instance_colors.get(k).copied().unwrap_or(Vec3::ONE);
                let flags = culled | if (determinant < 0.0) != it.pipe.cw { MIRRORED } else { 0 };
                copies.push(Copy { mesh: key, model: *m, instance: lists::instance(k, m, color), item: it.uniform, ii: it.first_instance + k as u32, flags });
            }
        }
        let boxes: Vec<Box3> = copies.iter().map(|c| casters::boxed(world.meshes[&c.mesh].bounds, &c.model)).collect();
        let tree = Tree::build(&boxes, 1);
        let moving = 1 + copies.len() * COPY_WORDS + tree.nodes.len() * 4;
        if !self.make_room(world, moving, &fresh) {
            return false;
        }

        let words = &mut world.words;
        words.clear();
        words.push(ids([(1 + copies.len() * COPY_WORDS) as u32, copies.len() as u32, 0, 0]));
        for i in &tree.order {
            let c = &copies[*i as usize];
            let m = &world.meshes[&c.mesh];
            let back = c.model.inverse().transpose();
            words.extend([back.x_axis.to_array(), back.y_axis.to_array(), back.z_axis.to_array()]);
            words.push(ids([m.at, m.at + m.triangles, m.at + m.vertices, m.at + m.colors]));
            words.push(ids([c.item, c.ii, c.flags, steps(&c.model)]));
            words.extend_from_slice(bytemuck::cast_slice::<InstanceU, V4>(&[c.instance]));
        }
        words.extend_from_slice(bytemuck::cast_slice::<Node, V4>(&tree.nodes));
        self.queue.write_buffer(&world.buffer.as_ref().unwrap().0, 0, bytemuck::cast_slice(words));
        true
    }

    /// Binds what shades `it` where rays met it, `matt` or as it looks. False where nothing can.
    pub(super) fn bind_hit(&self, pass: &mut wgpu::RenderPass, f: &Frame, it: &Item, matt: bool) -> bool {
        let into = if matt { Into::HitMatt } else { Into::Hit };
        let key = f.key(it, How { into: Into::Scene, flip: false }, false).hit(matt);
        let user = it.shader(into);
        let pipeline = match user {
            Some(u) => f.users[u].as_ref().and_then(|d| self.user_pipe(&d.program, Stage::Draw(key))),
            None => self.pipe(Program::Draw(key)),
        };
        let Some(pipeline) = pipeline else { return false };
        pass.set_pipeline(&pipeline);
        self.bind_look(pass, f, it, user, key);
        let folds = it.folds.and_then(|k| self.felt[&k].group.as_ref());
        pass.set_bind_group(1, folds.unwrap_or(&self.draw_group), &[(it.uniform as u64 * DRAW_STRIDE) as u32]);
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

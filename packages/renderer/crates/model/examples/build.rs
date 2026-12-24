//! Builds recipes and says what came out, or writes it as a GLB to look at:
//!   cargo run --release -p ms-model --example build -- <recipe.json> [out.glb]
//! With several `.json` files and no `.glb` it only times them.
use ms_model::{Mesh, build};
use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (out, recipes): (Vec<_>, Vec<_>) = args.iter().partition(|a| a.ends_with(".glb"));
    let mut failed = false;
    for file in recipes {
        let text = std::fs::read_to_string(file).unwrap_or_else(|e| panic!("{file}: {e}"));
        let mut best = f64::MAX;
        let mut built = Err(vec![]);
        let started = Instant::now();
        for run in 0.. {
            let t = Instant::now();
            built = build(&text);
            best = best.min(t.elapsed().as_secs_f64() * 1e3);
            if run == 200 || started.elapsed().as_secs_f64() > 2.0 {
                break;
            }
        }
        match &built {
            Ok(b) => {
                println!("{file}: {best:.2} ms, {} triangles, {} corners, {:?}, mesh {:032x}", b.mesh.indices.len() / 3, b.mesh.positions.len(), b.report, b.mesh.hash());
                b.mesh.groups.iter().for_each(|g| println!("  part \"{}\": {} triangles", b.mesh.parts[g.part as usize], g.count / 3));
                b.notes.iter().for_each(|n| println!("  note: {n}"));
                out.iter().for_each(|o| std::fs::write(o, glb(&b.mesh)).unwrap());
            }
            Err(issues) => {
                failed = true;
                println!("{file}: not built");
                issues.iter().for_each(|i| println!("  {i}"));
            }
        }
    }
    std::process::exit(failed as i32);
}

/// One primitive and one material per part.
fn glb(m: &Mesh) -> Vec<u8> {
    const COLORS: [[f32; 3]; 8] =
        [[0.78, 0.74, 0.68], [0.2, 0.32, 0.45], [0.75, 0.36, 0.2], [0.35, 0.5, 0.34], [0.85, 0.7, 0.3], [0.55, 0.55, 0.6], [0.5, 0.25, 0.4], [0.15, 0.15, 0.17]];
    let mut bin: Vec<u8> = Vec::new();
    let mut views = Vec::new();
    let mut put = |bytes: Vec<u8>, target: u32| {
        views.push(format!(r#"{{"buffer":0,"byteOffset":{},"byteLength":{},"target":{target}}}"#, bin.len(), bytes.len()));
        bin.extend(bytes);
    };
    put(m.positions.iter().flatten().flat_map(|v| v.to_le_bytes()).collect(), 34962);
    put(m.normals.iter().flatten().flat_map(|v| v.to_le_bytes()).collect(), 34962);
    // GLB counts v downwards.
    put(m.uvs.iter().flat_map(|u| [u[0], 1.0 - u[1]]).flat_map(|v| v.to_le_bytes()).collect(), 34962);
    put(m.indices.iter().flat_map(|v| v.to_le_bytes()).collect(), 34963);
    let edge = |f: fn(f32, f32) -> f32, from: f32| [0, 1, 2].map(|k| m.positions.iter().map(|p| p[k]).fold(from, f));
    let count = m.positions.len();
    let mut accessors = vec![
        format!(r#"{{"bufferView":0,"componentType":5126,"count":{count},"type":"VEC3","min":{:?},"max":{:?}}}"#, edge(f32::min, f32::MAX), edge(f32::max, f32::MIN)),
        format!(r#"{{"bufferView":1,"componentType":5126,"count":{count},"type":"VEC3"}}"#),
        format!(r#"{{"bufferView":2,"componentType":5126,"count":{count},"type":"VEC2"}}"#),
    ];
    let (mut primitives, mut materials) = (Vec::new(), Vec::new());
    for (i, g) in m.groups.iter().enumerate() {
        accessors.push(format!(r#"{{"bufferView":3,"byteOffset":{},"componentType":5125,"count":{},"type":"SCALAR"}}"#, g.start * 4, g.count));
        primitives.push(format!(r#"{{"attributes":{{"POSITION":0,"NORMAL":1,"TEXCOORD_0":2}},"indices":{},"material":{i}}}"#, i + 3));
        let [r, gr, b] = COLORS[i % COLORS.len()];
        let name = &m.parts[g.part as usize];
        materials.push(format!(r#"{{"name":{name:?},"pbrMetallicRoughness":{{"baseColorFactor":[{r},{gr},{b},1],"metallicFactor":0,"roughnessFactor":0.55}}}}"#));
    }
    let mut json = format!(
        r#"{{"asset":{{"version":"2.0"}},"scene":0,"scenes":[{{"nodes":[0]}}],"nodes":[{{"mesh":0}}],"meshes":[{{"primitives":[{}]}}],"materials":[{}],"accessors":[{}],"bufferViews":[{}],"buffers":[{{"byteLength":{}}}]}}"#,
        primitives.join(","),
        materials.join(","),
        accessors.join(","),
        views.join(","),
        bin.len()
    )
    .into_bytes();
    while json.len() % 4 != 0 {
        json.push(b' ');
    }
    let mut out = Vec::new();
    let total = 12 + 8 + json.len() + 8 + bin.len();
    for w in [0x46546C67, 2, total as u32, json.len() as u32, 0x4E4F534A] {
        out.extend(u32::to_le_bytes(w));
    }
    out.extend(json);
    out.extend((bin.len() as u32).to_le_bytes());
    out.extend(0x004E4942u32.to_le_bytes());
    out.extend(bin);
    out
}

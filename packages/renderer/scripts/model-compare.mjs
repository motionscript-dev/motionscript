// Whether the modeler makes the same models as WASM and on this machine, bit for bit:
//   node scripts/model-compare.mjs [cases per family, 40 by default]
// or how long recipes take as WASM, and how large the module is:
//   node scripts/model-compare.mjs --times [recipe.json...]
// Both build what they need, so they need cargo.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

const root = path.resolve(import.meta.dirname, "..");
const cargo = (...args) => execFileSync("cargo", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "inherit"] });

// 308 KB gzipped and not 415, as with the workspace's own `opt-level = 3`, and a third slower. Whatever has WebGPU has SIMD.
const FLAGS = ["-C", "strip=symbols", "-C", "opt-level=s", "-C", "llvm-args=-inline-threshold=10", "-C", "target-feature=+simd128"];

function compile(features) {
    cargo("rustc", "--locked", "--release", "-p", "ms-model", "--lib", "--crate-type", "cdylib", "--target", "wasm32-unknown-unknown", "--no-default-features", "--features", features, "--", ...FLAGS);
    return readFileSync(path.join(root, "target/wasm32-unknown-unknown/release/ms_model.wasm"));
}

async function start(module) {
    return (await WebAssembly.instantiate(module, {})).exports;
}

async function compare(count) {
    const native = cargo("run", "--locked", "--release", "-q", "-p", "ms-model", "--example", "hashes", "--", String(count)).trim().split("\n");
    const m = await start(await WebAssembly.compile(compile("wasm,cases")));
    const wasm = [];
    for (let f = 0; f < m.families(); f++) {
        for (let s = 0; s < m.case_count(f, count); s++) wasm.push(`${f} ${s} ${BigInt.asUintN(64, m.case_hash(f, s)).toString(16).padStart(16, "0")}`);
    }
    const other = native.flatMap((line, i) => (line === wasm[i] ? [] : [`native ${line}, WASM ${wasm[i]}`]));
    if (native.length !== wasm.length || other.length > 0) {
        console.error(`${other.length} of ${wasm.length} models differ (family, seed, hash):\n${other.slice(0, 20).join("\n")}`);
        process.exit(1);
    }
    console.log(`${wasm.length} models are the same as WASM and natively`);
}

function build(m, text) {
    const bytes = new TextEncoder().encode(text);
    const at = m.reserve(bytes.length);
    new Uint8Array(m.memory.buffer, at, bytes.length).set(bytes);
    return m.build(at, bytes.length);
}

function read(m, built) {
    const room = m.reserve(48);
    m.buffers(built, room);
    const words = new Uint32Array(m.memory.buffer, room, 12);
    const text = JSON.parse(new TextDecoder().decode(new Uint8Array(m.memory.buffer, words[10], words[11])));
    return { triangles: words[7] / 3, ...text };
}

/** How long it takes after each of a sculpture's edits is moved a little, in order. */
async function strokes(module, text) {
    const recipe = JSON.parse(text);
    const edits = Object.values(recipe.nodes).find((n) => n.op === "sculpt")?.edits;
    if (!edits) return undefined;
    const m = await start(module);
    m.release(build(m, text));
    const took = [];
    for (const e of edits.slice(1)) {
        const at = e.position ?? e.points?.[e.points.length >> 1];
        if (!at) continue;
        at[1] += 0.004;
        const t = performance.now();
        const b = build(m, JSON.stringify(recipe));
        took.push(performance.now() - t);
        m.release(b);
        if (took.length === 100) break;
    }
    return took.sort((a, b) => a - b);
}

async function times(files) {
    const folder = path.join(root, "crates/model/examples/recipes");
    const bytes = compile("wasm");
    const module = await WebAssembly.compile(bytes);
    console.log(`the module: ${(bytes.length / 1024).toFixed(0)} KB, ${(gzipSync(bytes, { level: 9 }).length / 1024).toFixed(1)} KB gzipped`);
    const plain = `{"v":1,"root":"a","nodes":{"a":{"op":"box","width":1,"height":2,"depth":3}}}`;
    const named = files.length > 0 ? files : readdirSync(folder).filter((f) => f.endsWith(".json")).map((f) => path.join(folder, f));
    for (const [name, text] of [["a plain box", plain], ...named.map((f) => [path.basename(f), readFileSync(f, "utf8")])]) {
        let [best, runs, built] = [Infinity, 0, undefined];
        // A new one each time, as it keeps what it made.
        for (const from = performance.now(); runs === 0 || (performance.now() - from < 2500 && runs < 2000); runs++) {
            const m = await start(module);
            const t = performance.now();
            const b = build(m, text);
            best = Math.min(best, performance.now() - t);
            built = read(m, b);
        }
        const issues = built.issues.map((i) => i.message).join("; ");
        console.log(`${name}: ${best < 0.1 ? `${(best * 1000).toFixed(1)} µs` : `${best.toFixed(1)} ms`}, ${built.triangles} triangles${issues && `, not built: ${issues}`}`);
        const again = await strokes(module, text);
        if (again) console.log(`  after a change to one edit: ${again[again.length >> 1].toFixed(1)} ms, ${again.at(-1).toFixed(1)} ms at most`);
    }
}

const [first, ...rest] = process.argv.slice(2);
if (first === "--times") await times(rest);
else await compare(Number(first ?? 40));

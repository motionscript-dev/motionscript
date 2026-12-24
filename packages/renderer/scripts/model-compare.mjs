// Runs the ms-model test build (`--features wasm,cases,libm`) and prints what `examples/hashes.rs` prints natively:
//   node scripts/model-compare.mjs <file.wasm> cases|round <count>
// or times the measured recipes:
//   node scripts/model-compare.mjs <file.wasm> times
import { readFileSync } from "node:fs";

const [file, what, count] = process.argv.slice(2);
const { instance } = await WebAssembly.instantiate(readFileSync(file), {});
const m = instance.exports;
const hex = (v) => BigInt.asUintN(64, v).toString(16).padStart(16, "0");
const lines = [];

if (what === "round") {
    for (let s = 0; s < Number(count); s++) lines.push(`${s} ${hex(m.round_hash(s, 0))} ${hex(m.round_hash(s, 1))}`);
} else if (what === "cases") {
    for (let f = 0; f < 14; f++) for (let s = 0; s < Number(count); s++) lines.push(`${f} ${s} ${hex(m.case_hash(f, s))}`);
} else {
    const best = (n, f) => {
        let ms = Infinity, v;
        for (let i = 0; i < n; i++) {
            const t = performance.now();
            v = f();
            ms = Math.min(ms, performance.now() - t);
        }
        return [ms, v];
    };
    for (const [name, n, f] of [
        ["small", 300, () => m.small()],
        ["medium", 40, () => m.medium(0)],
        ["building, windows repeated", 3, () => m.building(34, 20, 0)],
        ["building, one boolean", 2, () => m.building(34, 20, 1)],
    ]) {
        const [ms, v] = best(n, f);
        lines.push(`${name}: ${ms.toFixed(2)} ms with its mesh, ${m.tris()} tris, hash ${hex(v)}`);
    }
    const [ms] = best(5, () => m.boxes(20000));
    lines.push(`box with its mesh: ${(ms * 50).toFixed(0)} ns`);
}
console.log(lines.join("\n"));

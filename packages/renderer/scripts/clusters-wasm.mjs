// node scripts/clusters-wasm.mjs <folder of `--example dump`> [workers] [rounds]
// Builds clusters as WASM in workers that share no memory, times it, and compares the bytes with the native ones.
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const memory = (x) => x.memory.buffer;
const put = (x, words) => {
    const b = x.blob(words.length);
    new Uint32Array(memory(x), x.blob_at(b), words.length).set(words);
    return b;
};
const take = (x, b) => {
    const words = new Uint32Array(memory(x), x.blob_at(b), x.blob_words(b)).slice();
    x.blob_free(b);
    return words;
};

if (isMainThread) {
    const [folder, workers = '6', rounds = '3'] = process.argv.slice(2);
    const wasm = await WebAssembly.compile(readFileSync(fileURLToPath(new URL('../target/wasm32-unknown-unknown/release/ms_clusters.wasm', import.meta.url))));
    const mesh = ['positions', 'normals', 'uvs', 'indices'].map((n) => { const b = readFileSync(`${folder}/${n}.bin`); return new Uint32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); });
    const pool = await Promise.all(Array.from({ length: +workers }, () => new Promise((done) => { const w = new Worker(new URL(import.meta.url), { workerData: wasm }); w.once('message', () => done(w)); })));
    let best;
    for (let r = 0; r < +rounds; r++) {
        const t0 = performance.now(), laps = [];
        const lap = (name) => laps.push([name, performance.now()]);
        const x = (await WebAssembly.instantiate(wasm)).exports;
        const blobs = mesh.map((m) => put(x, m));
        lap('mesh in');
        const s = x.start(...blobs);
        lap('tiles');
        do {
            const n = x.tiles(s);
            // A tile stays with the worker that opened it.
            const owner = [];
            let next = 0, opened = 0, built = 0;
            await new Promise((done) => {
                const give = (w) => { if (next < n) { const i = next++; owner[i] = w; const raw = take(x, x.raw(s, i)); w.postMessage({ i, raw }, [raw.buffer]); } };
                for (const w of pool) {
                    w.removeAllListeners('message');
                    w.on('message', ({ i, edge, part }) => {
                        if (edge) {
                            x.put_edge(s, i, put(x, edge));
                            give(w);
                            if (++opened === n) for (let k = 0; k < n; k++) { const told = take(x, x.shared(s, k)); owner[k].postMessage({ i: k, told }, [told.buffer]); }
                        } else {
                            x.put_part(s, i, put(x, part));
                            if (++built === n) done();
                        }
                    });
                    give(w);
                }
            });
            lap(`${n} built`);
        } while (x.next(s));
        lap('joined');
        const all = performance.now() - t0, at = new Uint32Array(memory(x), x.result(s), 8);
        if (!best || all < best.all) best = { all, laps: laps.map(([n, t], i) => `${n} ${(t - (i ? laps[i - 1][1] : t0)).toFixed(0)}`), memory: memory(x).byteLength / 1e6 };
        for (let k = 0; k < 4; k++) {
            if (Buffer.compare(Buffer.from(memory(x), at[k * 2], at[k * 2 + 1]), readFileSync(`${folder}/out${k}.bin`))) throw new Error(`list ${k} is not what the native build makes`);
        }
    }
    console.log(`${mesh[3].length / 3} triangles, ${workers} workers on ${cpus()[0].model.trim()}: ${(best.all / 1000).toFixed(2)} s, the same bytes as native; ${best.laps.join(', ')} ms; ${best.memory.toFixed(0)} MB held here`);
    process.exit(0);
} else {
    const x = (await WebAssembly.instantiate(workerData)).exports, open = new Map();
    parentPort.on('message', ({ i, raw, told }) => {
        if (raw) {
            const t = x.open(put(x, raw)), edge = take(x, x.edge(t));
            open.set(i, t);
            parentPort.postMessage({ i, edge }, [edge.buffer]);
        } else {
            const part = take(x, x.build(open.get(i), put(x, told)));
            open.delete(i);
            parentPort.postMessage({ i, part }, [part.buffer]);
        }
    });
    parentPort.postMessage({});
}

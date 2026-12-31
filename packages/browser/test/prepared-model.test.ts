import { expect, it } from "vitest";
import { prepareModel3D } from "../src/model";

/** A `.glb` of one wave, `side` by `side` vertices. */
function wave(side: number): Uint8Array {
    const position = new Float32Array(side * side * 3), normal = new Float32Array(side * side * 3), index = new Uint32Array((side - 1) ** 2 * 6);
    for (let j = 0, i = 0; j < side; j++) for (let k = 0; k < side; k++, i += 3) {
        position.set([k / side, Math.sin(k / 9) * 0.02, j / side], i);
        normal.set([0, 1, 0], i);
    }
    for (let j = 0, i = 0; j < side - 1; j++) for (let k = 0; k < side - 1; k++, i += 6) {
        const v = j * side + k;
        index.set([v, v + side, v + 1, v + 1, v + side, v + side + 1], i);
    }
    const lists = [position, normal, index];
    let at = 0;
    const bufferViews = lists.map((l) => ({ buffer: 0, byteOffset: (at += l.byteLength) - l.byteLength, byteLength: l.byteLength }));
    const json = new TextEncoder().encode(JSON.stringify({
        asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 }] }],
        accessors: [[5126, side * side, "VEC3"], [5126, side * side, "VEC3"], [5125, index.length, "SCALAR"]].map(([componentType, count, type], bufferView) => ({ bufferView, componentType, count, type })),
        bufferViews, buffers: [{ byteLength: at }],
    }));
    const head = Math.ceil(json.length / 4) * 4, out = new Uint8Array(28 + head + at), to = new DataView(out.buffer);
    [0x46546c67, 2, out.length, head, 0x4e4f534a].forEach((v, i) => to.setUint32(i * 4, v, true));
    out.fill(0x20, 20, 20 + head);
    out.set(json, 20);
    to.setUint32(20 + head, at, true);
    to.setUint32(24 + head, 0x004e4942, true);
    lists.forEach((l, i) => out.set(new Uint8Array(l.buffer), 28 + head + bufferViews[i]!.byteOffset));
    return out;
}

it("saves in a model file what its large meshes are drawn by, once, and leaves a small one alone", { timeout: 60_000 }, async () => {
    const small = wave(40), large = wave(201);
    expect(await prepareModel3D(small)).toBe(small);
    const saved = await prepareModel3D(large);
    expect(new TextDecoder().decode(saved.subarray(0, 4000))).toContain("MOTIONSCRIPT_mesh_clusters");
    expect(saved.length / large.length).toBeGreaterThan(1.5);
    expect(saved.length / large.length).toBeLessThan(2.4);
    expect(await prepareModel3D(saved)).toBe(saved);
});

it("does the same in a worker of the host's own", { timeout: 60_000 }, async () => {
    const file = wave(201);
    const worker = new Worker(new URL("./prepared-model.worker.fixtures.ts", import.meta.url), { type: "module" });
    const saved = await new Promise<Uint8Array>((done, failed) => {
        worker.onmessage = (e: MessageEvent<Uint8Array | string>) => (typeof e.data === "string" ? failed(new Error(e.data)) : done(e.data));
        worker.onerror = (e) => failed(new Error(e.message));
        worker.postMessage(file);
    }).finally(() => worker.terminate());
    const here = await prepareModel3D(file);
    expect(saved.length).toBe(here.length);
    expect(saved.every((byte, i) => byte === here[i])).toBe(true);
});

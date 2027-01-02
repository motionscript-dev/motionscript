import { describe, expect, it } from "vitest";
import { Buf, Env, Gpu, Graphics3D, Mat, Scene3D, Tex } from "@motionscript/core";
import { encodeScene3D } from "../encode";
import { GeometryTable } from "../geometry-table";
import { TextureTable } from "../textures";
import { packShader, ProgramTable, structsOf } from "../programs";
import type { UserProgram } from "../../user-shaders";

const report = () => ({ unsupported: new Set<string>(), issues: [] as { kind: string; nodeId?: string; message: string }[] });

/** A host that compiles nothing: each packed source is a program of its own. */
function host(fields: UserProgram["report"]["fields"] = [], failed = false) {
    const packed: string[] = [];
    return {
        packed,
        program(scope: string, source: string): UserProgram {
            const key = `${scope}|${source}`;
            if (!packed.includes(key)) packed.push(key);
            return { id: packed.indexOf(key), scope: scope as never, source, state: failed ? "failed" : "ready", browser: [], settled: Promise.resolve(), used: 0, report: { ok: !failed, diagnostics: failed ? [{ line: 2, column: 5, length: 1, message: "no definition", source: "naga" }] : [], fields, size: 16, uses: 8 } };
        },
    };
}

const SIM = () => Gpu.sim({ step: 0.1, types: "struct P { position: vec3f, speed: f32 }", buffers: { ps: Gpu.buffer({ type: "P", count: 10 }) }, passes: [Gpu.kernel("@compute @workgroup_size(8) fn go(@builtin(global_invocation_id) id: vec3u) { ps[id.x].speed = 1.0; }", { over: "ps" })] });

describe("packed shaders", () => {
    it("leave a source with no inputs alone", () => {
        expect(packShader({ source: "fn shade() {}" })).toBe("fn shade() {}");
    });

    it("declare textures, then buffers with the structs they are made of", () => {
        const tex = Tex.shader("fn texel(in: TexelIn) -> vec4f { return vec4f(1.0); }", { width: 4, height: 4 });
        const dots = Buf.compute("struct Element { position: vec3f }\nfn element(i: u32, time: f32) -> Element { return Element(vec3f(0.0)); }", { count: 4 });
        const packed = packShader({ source: "SRC", textures: { tex }, buffers: { dots } });
        expect(packed).toBe("\u0001tex\u001ftex\u001f2d\u001f1\u001ebuf\u001fdots\u001fElement\u001etypes\u001fstruct Element { position: vec3f }\u0002SRC");
    });

    it("keep apart two structs of one name, and leave one the shader declares to it", () => {
        const a = Buf.compute("struct Element { a: f32 }\nfn element(i: u32, time: f32) -> Element { return Element(0.0); }", { count: 4 });
        const b = Buf.compute("struct Element { b: f32 }\nfn element(i: u32, time: f32) -> Element { return Element(0.0); }", { count: 4 });
        const both = packShader({ source: "", buffers: { a, b } });
        expect(both).toContain("buf\u001fb\u001fElement_b");
        expect(both).toContain("struct Element_b { b: f32 }");
        expect(packShader({ source: "struct Element { a: f32 }", buffers: { a } })).not.toContain("types");
    });

    it("read structs past comments", () => {
        expect([...structsOf("// struct No { a: f32 }\nstruct Yes { a: f32 }").keys()]).toEqual(["Yes"]);
    });
});

describe("encoding user shaders", () => {
    it("write a material that many draw once in a scope, and after that where it was", () => {
        const looks = () => [
            Mat.shader("fn surface(in: SurfaceIn) -> Surface { var o = new_surface(in); o.glow = vec3f(in.time); return o; }"),
            Mat.lit({ fill: "red", roughness: 0.2 }), Mat.lit({ fill: "green", layers: [{ material: { fill: "blue" }, strength: 0.5 }] } as never),
        ];
        const shared = looks();
        const words = (of: () => ReturnType<typeof looks>) => {
            const scene = new Scene3D();
            for (const [key, time] of [["a", 1], ["b", 2]] as const) {
                scene.begin({ id: key, transform: {}, time } as never);
                for (let i = 0; i < 3; i++) for (const material of of()) scene.draw(new Graphics3D().sphere({ radius: 1 + i, material } as never));
                scene.end();
            }
            const h = host();
            return encodeScene3D(scene, report() as never, new TextureTable(), new GeometryTable(), { host: h, table: new ProgramTable() });
        };
        const AGAIN = 0xffff, one = words(() => shared), apart = words(looks);
        const places = [...one.keys()].filter((i) => one[i] === AGAIN).map((i) => one[i + 1]);
        // Two reads the time of its scope, and the layered one is no plain value: in each scope each is written once.
        expect(places).toHaveLength(3 * 6 - 5);
        expect(new Set(places).size).toBe(5);
        for (const at of places) expect(one.subarray(at, at + 2)).not.toContain(AGAIN);
        expect(apart.length).toBeGreaterThan(one.length);
    });

    it("says what doesn't compile, with its place and node", () => {
        const r = report();
        const scene = new Scene3D();
        scene.begin({ id: "water", transform: {} } as never);
        scene.draw(new Graphics3D().plane({ material: Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return nope; }") }));
        scene.end();
        encodeScene3D(scene, r as never, undefined, undefined, { host: host([], true) as never, table: new ProgramTable() });
        expect(r.issues.map((i) => [i.kind, i.nodeId])).toEqual([["shader", "water"]]);
        expect(r.issues[0].message).toContain("line 2:5");
        expect(r.issues[0]).toHaveProperty("lacks", "object");
    });

    it("says that a picture without its sky still has its objects", () => {
        const r = report();
        const scene = new Scene3D().environment(Env.shader("fn sky(dir: vec3f) -> vec3f { return nope; }"));
        encodeScene3D(scene, r as never, undefined, undefined, { host: host([], true) as never, table: new ProgramTable() });
        expect(r.issues[0]).toHaveProperty("lacks", "detail");
    });

    it("draws a surface's fallback when it doesn't compile", () => {
        const words = (material: object, failed: boolean) => {
            const scene = new Scene3D();
            scene.begin({ id: "a", transform: {} } as never);
            scene.draw(new Graphics3D().plane({ material: material as never }));
            scene.end();
            const r = report();
            return { words: [...encodeScene3D(scene, r as never, undefined, undefined, { host: host([], failed) as never, table: new ProgramTable() }) as Uint32Array], issues: r.issues.length };
        };
        const plain = Mat.lit({ fill: "red", lighting: { type: "unlit" } });
        const surface = { ...Mat.shader("fn shade(in: SurfaceIn) -> vec4f { return nope; }"), fallback: plain };
        expect(words(surface, true).words).toEqual(words(plain, true).words);
        expect(words(surface, true).issues).toBe(1);
        expect(words(surface, false).words).not.toEqual(words(plain, false).words);
    });

    it("says which of Params is given no value", () => {
        const r = report();
        const fields = [{ name: "amount", offset: 0, scalar: 0, components: 1, elements: 1, stride: 0, type: "f32" }];
        encodeScene3D(new Scene3D().environment(Env.shader("fn sky(dir: vec3f) -> vec3f { return dir; }")), r as never, undefined, undefined, { host: host(fields) as never, table: new ProgramTable() });
        expect(r.issues.map((i) => i.kind)).toEqual(["params"]);
    });

    it("keeps a program's slot while its structure is the same, whatever frame built it", () => {
        const table = new ProgramTable();
        const at = { node: "n", time: 0 };
        table.begin();
        const first = table.slot(SIM(), at);
        table.end();
        table.begin();
        expect(table.slot(SIM(), at)).toBe(first);
        expect(table.slot(SIM(), { node: "other", time: 0 })).not.toBe(first);
        expect(table.end()).toHaveLength(2);
        table.begin();
        expect(table.end()).toEqual([]);
        // Dropped, so the next is new: its state starts over.
        table.begin();
        expect(table.slot(SIM(), at)).not.toBe(first);
    });

    it("redraws with the clock only what reads it", () => {
        const draw = (elapsed: number, uses: number) => {
            const h = host();
            const program = h.program.bind(h);
            h.program = (scope, source) => { const p = program(scope, source); p.report.uses = uses; return p; };
            const scene = new Scene3D().environment(Env.shader("fn sky(dir: vec3f) -> vec3f { return dir; }"));
            scene.elapsed = elapsed;
            return encodeScene3D(scene, report() as never, undefined, undefined, { host: h as never, table: new ProgramTable() });
        };
        expect(draw(0, 0)).toEqual(draw(1, 0));
        expect(draw(0, 8)).not.toEqual(draw(1, 8));
    });
});

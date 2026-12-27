import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { brotliCompressSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import { buildSolid, decodeImage, encodeJpeg, encodePng, MsText, rasterizeSvg, validate_shader } from "../index.js";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const INTER = readFileSync(here("../../../e2e/fonts/inter/inter-regular.ttf"));

/** The page's WASM build, which the addon must answer exactly like for anything without a GPU. */
type Wasm = typeof import("../../../renderer/web/pkg/ms_renderer.js");
let wasm: Wasm;

beforeAll(async () => {
    wasm = await import("../../../renderer/web/pkg/ms_renderer.js");
    await wasm.default({ module_or_path: readFileSync(here("../../../renderer/web/pkg/ms_renderer_bg.wasm")) });
});

/** `ttf` as a WOFF2 that transforms no table. */
function woff2(ttf: Buffer): Buffer {
    const base128 = (n: number): number[] => {
        const out = [n & 0x7f];
        for (let rest = n >>> 7; rest > 0; rest >>>= 7) out.unshift(0x80 | (rest & 0x7f));
        return out;
    };
    const tables = Array.from({ length: ttf.readUInt16BE(4) }, (_, i) => {
        const at = 12 + i * 16;
        const from = ttf.readUInt32BE(at + 8);
        return { tag: ttf.toString("latin1", at, at + 4), body: ttf.subarray(from, from + ttf.readUInt32BE(at + 12)) };
    });
    // `loca` follows `glyf`, as the format asks.
    const loca = tables.splice(tables.findIndex((t) => t.tag === "loca"), 1)[0];
    tables.splice(tables.findIndex((t) => t.tag === "glyf") + 1, 0, loca);
    // Each tag written out; version 3 is what leaves `glyf` and `loca` as they are.
    const directory = Buffer.from(tables.flatMap((t) => [t.tag === "glyf" || t.tag === "loca" ? 0xff : 0x3f, ...Buffer.from(t.tag, "latin1"), ...base128(t.body.length)]));
    const data = brotliCompressSync(Buffer.concat(tables.map((t) => t.body)));
    const out = Buffer.alloc((48 + directory.length + data.length + 3) & ~3);
    out.write("wOF2");
    out.writeUInt32BE(ttf.readUInt32BE(0), 4);
    out.writeUInt32BE(out.length, 8);
    out.writeUInt16BE(tables.length, 12);
    out.writeUInt32BE(ttf.length, 16);
    out.writeUInt32BE(data.length, 20);
    directory.copy(out, 48);
    data.copy(out, 48 + directory.length);
    return out;
}

describe("MsText", () => {
    const both = () => {
        const page = new wasm.MsText();
        const node = new MsText();
        expect(node.register_font(INTER, "Inter")).toBe(page.register_font(INTER, "Inter"));
        return { page, node };
    };

    it("measures text exactly as the WASM build does", () => {
        const { page, node } = both();
        for (const [text, size, weight, spacing, slant] of [["Hello, world", 24, 400, 0, 0], ["Wide", 96, 700, 2, 1], ["", 12, 400, 0, 0]] as const) {
            expect(node.measure_text(text, size, "Inter", weight, spacing, slant)).toEqual(page.measure_text(text, size, "Inter", weight, spacing, slant));
        }
    });

    it("reads a WOFF2 as the font inside it, and refuses what is no font", () => {
        const text = new MsText();
        expect(text.register_font(INTER, "Inter")).toBeGreaterThanOrEqual(0);
        expect(text.register_font(woff2(INTER), "Web")).toBeGreaterThanOrEqual(0);
        expect(text.measure_text("Hamburg", 40, "Web", 400, 0, 0)).toEqual(text.measure_text("Hamburg", 40, "Inter", 400, 0, 0));
        expect(text.register_font(woff2(INTER).subarray(0, 200), "Cut")).toBe(-1);
    });

    it("lays out a wrapped block exactly as the WASM build does", () => {
        const { page, node } = both();
        const text = "A paragraph long enough to wrap onto a few lines";
        const runs = new Float32Array([text.length, 20, 400, 0, 0, 0]);
        const args = [text, runs, "Inter", 20, 0, 1.2, 0, 1, true, 160, 200] as const;
        const flat = node.text_block(...args);
        expect(flat[2]).toBeGreaterThan(1);
        expect(flat).toEqual(page.text_block(...args));
        expect(node.layout(text, runs, "Inter", 1.2, 0, 160, 160)).toEqual(page.layout(text, runs, "Inter", 1.2, 0, 160, 160));
    });
});

describe("solids", () => {
    const RECIPES = here("../../../renderer/crates/model/examples/recipes/");

    it("are the same to the bit as the page's modeler makes them", async () => {
        const { connect } = await import("../../../renderer/web/src/r3d/modeler.js" as string) as { connect(m: unknown): typeof buildSolid };
        // Node has it, but its types do not.
        const { WebAssembly } = globalThis as unknown as { WebAssembly: { instantiate(bytes: Uint8Array, imports: object): Promise<{ instance: { exports: unknown } }> } };
        const { instance } = await WebAssembly.instantiate(readFileSync(here("../../../renderer/web/pkg/ms_model.wasm")), {});
        const page = connect(instance.exports);
        for (const name of ["facade", "flange", "vase", "bottle", "bays", "window", "machine-part"]) {
            const recipe = readFileSync(`${RECIPES}${name}.json`, "utf8");
            const [a, b] = [buildSolid(recipe), page(recipe)];
            expect(a.indices.length, name).toBeGreaterThan(100);
            expect(a.told, name).toBe(b.told);
            for (const key of ["positions", "normals", "uvs", "indices", "groups"] as const) {
                expect(Buffer.from(a[key].buffer, a[key].byteOffset, a[key].byteLength).equals(Buffer.from(b[key].buffer)), `${name} ${key}`).toBe(true);
            }
        }
    });

    it("have the faces core says a lathe has", async () => {
        const { plainNames, Solid } = await import("@motionscript/core");
        let seed = 7;
        const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
        const seen = new Set<string>();
        for (let i = 0; i < 400; i++) {
            // On a coarse grid, for flat ends, points on the axis and points given twice.
            const inner = Array.from({ length: 1 + Math.floor(random() * 5) }, (): [number, number] => [Math.floor(random() * 4) / 3, Math.floor(random() * 4) / 3]);
            const points = [[random() < 0.7 ? 0 : 0.5, 0], ...inner, [random() < 0.7 ? 0 : 0.5, 1]].flatMap((p) => (random() < 0.2 ? [p, p] : [p])) as [number, number][];
            const smooth = random() < 0.3;
            const solid = Solid.lathe({ points, smooth, capped: random() < 0.7, sweep: random() < 0.3 ? 200 : 360, segments: 5 });
            const plain = solid.plain();
            if (!plain) continue;
            const { told } = buildSolid(JSON.stringify(solid.faced().recipe));
            const { parts, issues = [] } = JSON.parse(told) as { parts?: string[]; issues?: { message: string }[] };
            // Profiles that cross themselves are refused for that.
            expect(issues.filter((issue) => issue.message.includes("face")), JSON.stringify(points)).toEqual([]);
            // The modeler goes by the straight line, and a smooth one can swing out of what is flat.
            if (!parts || issues.length > 0 || smooth) continue;
            const names = plainNames(plain);
            expect(parts.filter((part) => !names.includes(part)), JSON.stringify(points)).toEqual([]);
            seen.add([...names].sort().join());
        }
        expect(seen.size).toBeGreaterThan(5);
    });

    it("say what is wrong with a recipe", () => {
        const { told, positions } = buildSolid('{"v":1,"root":"a","nodes":{"a":{"op":"boks"}}}');
        expect(positions).toHaveLength(0);
        expect((JSON.parse(told) as { issues: unknown[] }).issues).toEqual([{ step: "a", message: expect.stringContaining('"box"') }]);
    });

    it("get the same letters", () => {
        const page = new wasm.MsText(), node = new MsText();
        page.register_font(INTER, "Inter");
        node.register_font(INTER, "Inter");
        const args = ["A8", new Float32Array([2, 100, 700, 0, 0, 0]), "Inter", 100, 0, 0, 2, 1, false, 0, 0, new Uint8Array(1), new Float32Array(0), new Float32Array(0)] as const;
        expect(node.text_outlines(...args)).toEqual(page.text_outlines(...args));
        // Two squares over each other are one line around both.
        const [points, counts] = [Float32Array.of(0, 0, 2, 0, 2, 2, 0, 2, 1, 1, 3, 1, 3, 3, 1, 3), Uint32Array.of(4, 4)];
        const merged = node.merge_rings(points, counts);
        expect(merged[0]).toBe(8);
        expect(merged).toHaveLength(17);
        expect(merged).toEqual([...wasm.merge_rings(points, counts)]);
    });
});

describe("validate_shader", () => {
    it("reports valid and broken WGSL as the WASM build does", () => {
        const good = "struct Params { tint: vec4f }\nfn fill(p: vec2f) -> vec4f { return params.tint; }";
        const bad = "fn fill(p: vec2f) -> vec4f { return nope; }";
        for (const [kind, source] of [[0, good], [0, bad], [1, bad], [11, "fn brush(in: BrushIn) -> vec4f { return in.paint; }"], [11, "builtin:wash"]] as const) {
            expect(validate_shader(kind, source)).toBe(wasm.validate_shader(kind, source));
        }
        expect(JSON.parse(validate_shader(0, bad)).ok).toBe(false);
    });
});

describe("image codecs", () => {
    // One opaque red pixel and one half-transparent white one, straight alpha.
    const straight = new Uint8Array([255, 0, 0, 255, 255, 255, 255, 128]);

    it("decodes a PNG to premultiplied pixels, as the browser's image copy uploads them", () => {
        const decoded = decodeImage(encodePng(straight, 2, 1));
        expect([decoded.width, decoded.height]).toEqual([2, 1]);
        expect([...decoded.data]).toEqual([255, 0, 0, 255, 128, 128, 128, 128]);
    });

    it("writes a JPEG that decodes to the same size", () => {
        const rgba = new Uint8Array(16 * 8 * 4).fill(200);
        const jpeg = encodeJpeg(rgba, 16, 8, 90);
        expect([...jpeg.subarray(0, 2)]).toEqual([0xff, 0xd8]);
        expect(decodeImage(jpeg)).toMatchObject({ width: 16, height: 8 });
    });

    it("rejects bytes that are no image", () => {
        expect(() => decodeImage(new Uint8Array([1, 2, 3, 4]))).toThrow();
    });

    it("rasterizes an SVG at its own size and stretched", () => {
        const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="2"><rect width="4" height="2" fill="#00ff00"/></svg>');
        const own = rasterizeSvg(svg);
        expect([own.width, own.height]).toEqual([4, 2]);
        const big = rasterizeSvg(svg, 8, 8);
        expect([big.width, big.height]).toEqual([8, 8]);
        expect([...big.data.subarray(0, 4)]).toEqual([0, 255, 0, 255]);
    });
});

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { decodeImage, encodeJpeg, encodePng, MsText, rasterizeSvg, validate_shader } from "../index.js";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const INTER = readFileSync(here("../../../e2e/fonts/inter/inter-regular.ttf"));

/** The page's WASM build, which the addon must answer exactly like for anything without a GPU. */
type Wasm = typeof import("../../../renderer/web/pkg/ms_renderer.js");
let wasm: Wasm;

beforeAll(async () => {
    wasm = await import("../../../renderer/web/pkg/ms_renderer.js");
    await wasm.default({ module_or_path: readFileSync(here("../../../renderer/web/pkg/ms_renderer_bg.wasm")) });
});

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

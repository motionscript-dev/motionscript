// The package's library build: the engine entry (src/engine) as ESM in dist/,
// with core left as an import and the renderer's WASM emitted beside it. Nothing
// else is imported: a server installs this package, so a browser-only dependency
// (mediabunny for video) belongs to @motionscript/browser, which passes it in, and
// what unpacks compressed models is bundled, in chunks of their own.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { base64 } from "./base64";
import { basisAnywhere } from "./basis";

const external = /^@motionscript\/core(\/.*)?$/;
const WASM = "ms_renderer_bg.wasm";
const MODELER = "ms_model.wasm";
const DEFAULT_URL = `new URL('${WASM}', import.meta.url)`;
const HIDDEN_URL = `new URL('ms_renderer_bg' + '.wasm', import.meta.url)`;

const MODELER_URL = `new URL("../../pkg/ms_model.wasm", import.meta.url)`;

/**
 * Library mode inlines every `new URL(…, import.meta.url)` asset as base64,
 * which would ship the 2 MB WASM inside the JS. The reference is hidden from
 * the asset plugin (the output keeps a plain relative URL, which a host's
 * bundler resolves), and the file is emitted beside the entry.
 */
function wasmBeside(): Plugin {
    return {
        name: "renderer-wasm-beside",
        transform(code, id) {
            if (id.endsWith("ms_renderer.js")) return code.replace(DEFAULT_URL, HIDDEN_URL);
            if (id.endsWith("r3d/modeler.ts")) {
                if (!code.includes(MODELER_URL)) throw new Error("modeler.ts names its WASM differently: see wasmBeside");
                return code.replace(MODELER_URL, `new URL('ms_model' + '.wasm', import.meta.url)`);
            }
        },
        generateBundle() {
            for (const file of [WASM, MODELER]) this.emitFile({ type: "asset", fileName: file, source: readFileSync(fileURLToPath(new URL(`pkg/${file}`, import.meta.url))) });
            this.emitFile({ type: "asset", fileName: "index.d.ts", source: readFileSync(fileURLToPath(new URL("src/engine/public.d.ts", import.meta.url))) });
        },
    };
}

/** Draco's loader looks for its files where it thinks it runs; handed its binary, it needs neither Node nor a page. */
function dracoAnywhere(): Plugin {
    return {
        name: "renderer-draco",
        enforce: "pre",
        transform(code, id) {
            if (!id.endsWith("draco_decoder_nodejs.js")) return;
            if (!code.includes("globalThis.process")) throw new Error("draco3d's loader changed: see dracoAnywhere");
            return code.replaceAll("globalThis.process", "undefined");
        },
    };
}

export default defineConfig({
    root: fileURLToPath(new URL(".", import.meta.url)),
    publicDir: false,
    plugins: [wasmBeside(), base64(), dracoAnywhere(), basisAnywhere()],
    build: {
        outDir: fileURLToPath(new URL("../dist", import.meta.url)),
        emptyOutDir: true,
        target: "es2022",
        minify: false,
        sourcemap: true,
        lib: {
            entry: fileURLToPath(new URL("src/engine/index.ts", import.meta.url)),
            formats: ["es"],
            fileName: () => "index.js",
        },
        rolldownOptions: { external: (id: string) => external.test(id) },
    },
});

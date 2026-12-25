import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";

/**
 * What a consumer's bundler keeps of this package, bundled for real with rolldown (the bundler Vite 8 runs): every
 * export, and nothing but core outside it. A platform dependency creeping in (a renderer, an encoder, a compiler) would
 * land in every server and page that imports the frame loop.
 */

const BARREL = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const CONSUMER = "\0consumer";

async function bundle(source: string): Promise<{ code: string; entry: string; imports: string[] }> {
    const build = await rolldown({
        input: CONSUMER,
        logLevel: "silent",
        resolve: { alias: { "@motionscript/runtime": BARREL } },
        external: (id) => /^[@a-z]/.test(id) && id !== "@motionscript/runtime",
        plugins: [{
            name: "consumer",
            resolveId: (id) => (id === CONSUMER ? id : null),
            load: (id) => (id === CONSUMER ? source : null),
        }],
    });
    try {
        const { output } = await build.generate({ format: "esm" });
        const chunks = output.flatMap((file) => (file.type === "chunk" ? [file] : []));
        const own = new Set(chunks.map((c) => c.fileName));
        return {
            code: chunks.map((c) => c.code).join("\n"), entry: chunks.filter((c) => c.isEntry).map((c) => c.code).join("\n"),
            imports: [...new Set(chunks.flatMap((c) => c.imports))].filter((id) => !own.has(id)),
        };
    } finally {
        await build.close();
    }
}

describe("a consumer bundled with rolldown", () => {
    it("imports nothing but core, whatever it takes", async () => {
        const { imports } = await bundle(`export * from "@motionscript/runtime";`);

        expect(imports).toContain("@motionscript/core");
        expect(imports.filter((id) => id !== "@motionscript/core" && !id.startsWith("@motionscript/core/"))).toEqual([]);
    });

    it("loads what lays photos on a model only when it is called", async () => {
        const { code, entry } = await bundle(`export { wrapStage3D } from "@motionscript/runtime";`);

        expect(code).toMatch(/wrapPhotos/);
        expect(entry).not.toMatch(/wrapPhotos/);
    });

    it("loads what finds a form in photos only when it is called", async () => {
        const { code, entry } = await bundle(`export { formOfPhotos3D } from "@motionscript/runtime";`);

        expect(code).toMatch(/formPhotos/);
        expect(entry.length).toBeLessThan(2000);
    });

    it("keeps only the scheduler when only the scheduler is imported", async () => {
        const { code } = await bundle(`export { planChunks } from "@motionscript/runtime";`);

        expect(code).toMatch(/planChunks/);
        expect(code).not.toMatch(/createBufferSource|StateEvaluator/);
    });
});

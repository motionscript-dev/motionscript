import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { Registry } from "@/document/registry";
import NAMES from "./v1-names.json";

// `@motionscript/sdk/v1` and `/v1/component` are these two barrels. The lists are every value name they were cut with: a
// name may join, but one that leaves or is renamed breaks every component that imports the path. Types are erased
// before a component links, so only values are held here.
const here = dirname(fileURLToPath(import.meta.url));
const load = (path: string): Promise<Record<string, unknown>> =>
    import(/* @vite-ignore */ pathToFileURL(resolve(here, path)).href) as Promise<Record<string, unknown>>;

describe.each([
    ["@motionscript/sdk/v1", "../index.ts", NAMES.sdk],
    ["@motionscript/sdk/v1/component", "../../component.ts", NAMES.component],
])("%s", (specifier, path, names) => {
    it("still exports every name it was cut with", async () => {
        const barrel = await load(path);
        const gone = names.filter((name) => !(name in barrel));
        expect(
            gone,
            `${specifier} no longer exports ${gone.join(", ")}. Removing or renaming a name breaks every component on ` +
                "this path: that needs a new version, with a shim that keeps the old name here.",
        ).toEqual([]);
    }, 60_000);
});

describe("a component's import", () => {
    it.each(["@motionscript/sdk/v1", "@motionscript/sdk"])("links from %s", async (specifier) => {
        const registry = new Registry({ dynamicNodes: { sdk: await load("../index.ts"), compile: async (source) => source } });
        const source = `const sdk = require("${specifier}"); new sdk.Graphics2D().rect({ width: 4, height: 4 }).fill("red"); module.exports.default = sdk.component2d({ key: "it" });`;
        await expect(registry.addNodeFromSource(source)).resolves.toBeDefined();
    });
});

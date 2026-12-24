import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { Registry } from "@/document/registry";
import { V1_REMOVED } from "../v1";
import V1 from "./v1-names.json";
import V2 from "./v2-names.json";

// `@motionscript/sdk/v2` and `/v2/component` are these two barrels, and `/v1` the same with `V1_REMOVED`. The lists are
// every value name a version had when it was cut: a name may join, but one that leaves or is renamed breaks every
// component that imports the path. Types are erased before a component links, so only values are held here.
const here = dirname(fileURLToPath(import.meta.url));
const load = (path: string): Promise<Record<string, unknown>> =>
    import(/* @vite-ignore */ pathToFileURL(resolve(here, path)).href) as Promise<Record<string, unknown>>;

describe.each([
    ["@motionscript/sdk/v1", "../index.ts", V1.sdk, V1_REMOVED],
    ["@motionscript/sdk/v1/component", "../../component.ts", V1.component, {}],
    ["@motionscript/sdk/v2", "../index.ts", V2.sdk, {}],
    ["@motionscript/sdk/v2/component", "../../component.ts", V2.component, {}],
])("%s", (specifier, path, names, more) => {
    it("still exports every name it was cut with", async () => {
        const barrel = { ...await load(path), ...more };
        const gone = names.filter((name) => !(name in barrel));
        expect(
            gone,
            `${specifier} no longer exports ${gone.join(", ")}. Removing or renaming a name breaks every component on ` +
                "this path: that needs a new version, with a shim that keeps the old name here.",
        ).toEqual([]);
    }, 60_000);
});

describe("a component written for engine 1", () => {
    const run = async (body: string, specifier = "@motionscript/sdk/v1") => {
        const registry = new Registry({ dynamicNodes: { sdk: await load("../index.ts"), compile: async (source) => source } });
        return registry.addNodeFromSource(`const sdk = require("${specifier}"); ${body}; module.exports.default = sdk.component2d({ key: "it" });`);
    };

    it("links a 2D component as before", async () => {
        await expect(run('new sdk.Graphics2D().rect({ width: 4, height: 4 }).fill("red")')).resolves.toBeDefined();
    });

    it.each([
        ["sdk.Geo.box({ width: 2 })", /write `Solid\.box\(.*sdk\/v2/],
        ["sdk.Geo.icosahedron()", /Solid\.polyhedron\(\{ shape: "icosahedron"/],
        ["sdk.Mat.standard({})", /write `Mat\.lit/],
        ["sdk.Post.dof({})", /`fStop`/],
        ["sdk.Material.single({})", /Material\.whole/],
        ["sdk.segmentsOf(3, [1])", /pass them to `Solid`/],
        ["sdk.evaluateRoundedBox({})", /cornerRadius/],
    ])("stops at %s with what to write now", async (call, message) => {
        await expect(run(call)).rejects.toThrow(message);
        await expect(run(call, "motion-script")).rejects.toThrow(message);
    });

    it("has only today's names on /v2, where the old builders say the same", async () => {
        await expect(run("sdk.Geo.box({})", "@motionscript/sdk/v2")).rejects.toThrow(/Solid\.box/);
        await expect(run('if ("segmentsOf" in sdk) throw new Error("there")', "@motionscript/sdk/v2")).resolves.toBeDefined();
    });
});

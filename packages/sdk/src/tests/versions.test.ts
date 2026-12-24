import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// Loaded by URL, as core's barrel tests do: a literal import of `../index` is a barrel import, which lint forbids.
const here = dirname(fileURLToPath(import.meta.url));
const load = (path: string): Promise<Record<string, unknown>> =>
    import(/* @vite-ignore */ pathToFileURL(resolve(here, path)).href) as Promise<Record<string, unknown>>;

// The latest version of each path is its bare path exactly: the same names, the same values. `/v1` has beside them the
// names of its own that are gone, which say so. Core's `sdk/tests/versions.test.ts` holds what each promises.
describe.each([
    ["./v1", "../v1.ts", "../index.ts", ["evaluateRoundedBox", "segmentsOf"]],
    ["./v1/component", "../v1-component.ts", "../component.ts", []],
    ["./v2", "../v2.ts", "../index.ts", []],
    ["./v2/component", "../v2-component.ts", "../component.ts", []],
])("%s", (_subpath, versionedPath, latestPath, gone) => {
    it("hands out what the bare path does, and what it alone promised", async () => {
        const [versioned, latest] = await Promise.all([load(versionedPath), load(latestPath)]);
        expect(Object.keys(versioned).sort()).toEqual([...Object.keys(latest), ...gone].sort());
        for (const name of Object.keys(latest)) expect(versioned[name], name).toBe(latest[name]);
        for (const name of gone) expect(versioned[name], name).toThrow(/no longer in the engine/);
    }, 60_000);
});

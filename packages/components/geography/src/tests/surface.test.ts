import { describe, expect, it } from "vitest";
import * as root from "..";
import * as v1 from "../v1";
import * as v2 from "../v2";
import * as kit from "../unstable";
import * as shared0 from "../border";
import * as shared1 from "../globe";
import * as shared2 from "../map";

/**
 * The root of `@motionscript/geography` is the promised surface, named one by one: a name leaving it breaks a host, a name
 * arriving widens what the package keeps. `./kit` (`unstable.ts`) is everything, and any release may change it.
 */
const STABLE = [
    "GeoBorder",
    "GeoGlobe",
    "GeoGlobe3d",
    "GeoMap",
    "GeoMap3d",
    "NODES",
    "geoLoaderSource",
    "geoPmtilesSource",
    "geoRegistry",
    "geoTiles",
    "geoUrlSource",
];

const values = (module: object) => module as Record<string, unknown>;

describe("the package surface", () => {
    it("exports the stable names from the root, and nothing else", () => {
        expect(Object.keys(root).sort()).toEqual([...STABLE].sort());
    });

    it.each([["/v1", v1], ["/v2", v2]])("exports the same names from %s, each the root's own value", (_path, versioned) => {
        expect(Object.keys(versioned).sort()).toEqual([...STABLE].sort());
        for (const name of STABLE) expect(values(versioned)[name], name).toBe(values(root)[name]);
    });

    it("hands out each stable value from the kit too", () => {
        for (const name of STABLE.filter((n) => n !== "NODES")) expect(values(kit)[name], name).toBe(values(root)[name]);
    });

    it("carries everything a copied component imports from the kit", () => {
        for (const module of [shared0, shared1, shared2]) {
            for (const [name, value] of Object.entries(module)) expect(values(kit)[name], name).toBe(value);
        }
    });
});

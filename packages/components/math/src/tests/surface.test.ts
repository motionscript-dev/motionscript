import { describe, expect, it } from "vitest";
import * as root from "..";
import * as v1 from "../v1";
import * as kit from "../unstable";

/**
 * The root of `@motionscript/math` is the promised surface, named one by one: a name leaving it breaks a host, a name
 * arriving widens what the package keeps. `./kit` (`unstable.ts`) is everything, and any release may change it.
 */
const STABLE = [
    "Formulas",
    "Latex",
    "NODES",
    "loadMathJax",
];

const values = (module: object) => module as Record<string, unknown>;

describe("the package surface", () => {
    it("exports the stable names from the root, and nothing else", () => {
        expect(Object.keys(root).sort()).toEqual([...STABLE].sort());
    });

    it("exports the same names from /v1, each the root's own value", () => {
        expect(Object.keys(v1).sort()).toEqual([...STABLE].sort());
        for (const name of STABLE) expect(values(v1)[name], name).toBe(values(root)[name]);
    });

    it("hands out each stable value from the kit too", () => {
        for (const name of STABLE.filter((n) => n !== "NODES")) expect(values(kit)[name], name).toBe(values(root)[name]);
    });
});

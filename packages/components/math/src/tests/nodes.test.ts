import { describe, expect, it } from "vitest";
import { Registry } from "@motionscript/sdk";
import { NODES } from "../nodes";

const registry = new Registry({ nodes: NODES });
const properties = registry.describe("latex")!.properties ?? {};
const commands = registry.commandKeys("latex");

describe("the formula's node type", () => {
    it("is the one type this package registers", () => {
        const core = new Set(new Registry().nodeKeys());
        expect(registry.nodeKeys().filter((key) => !core.has(key))).toEqual(["latex"]);
    });

    it("publishes its own commands beside the inherited ones", () => {
        const inherited = new Set(registry.commandKeys("rect"));
        expect(commands.filter((name) => !inherited.has(name)).sort()).toEqual(["morphTo", "partFillTo", "writeTo"]);
        for (const shared of ["moveTo", "fadeTo", "shadowTo"]) expect(commands).toContain(shared);
    });

    it("takes the paints it draws, and reveals itself by writing, not trimming", () => {
        for (const name of ["fill", "stroke", "finish", "shadow"]) expect(properties).toHaveProperty(name);
        for (const name of ["start", "end"]) expect(properties).not.toHaveProperty(name);
        expect(commands).not.toContain("progressTo");
    });

    it("gives no command the name of a property, so a scene can build", () => {
        for (const name of commands) expect(name in properties, name).toBe(false);
    });
});

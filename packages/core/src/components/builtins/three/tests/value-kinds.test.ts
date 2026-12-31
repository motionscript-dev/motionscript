import { describe, expect, it } from "vitest";

import { valueKinds3D } from "@/components/modules/value-kinds3d";
import { Registry } from "@/document/registry";
import { checkStageProps } from "@/document/stage-issues";
import type { ValidationIssue } from "@/document/validate";
import { lightIssues3D } from "@/render3d/light";
import { lightingIssue3D } from "@/render3d/lighting";

const registry = new Registry();
const kindsOf = (key: string) => valueKinds3D(Object.values(registry.describe(key)!.properties!).map((p) => p.kind));

describe("the kinds of a 3D node's values", () => {
    it("tells of every kind a stage and a mesh have, and of those they hold", () => {
        expect(Object.keys(kindsOf("canvas3d")).sort()).toEqual([
            "clock3d", "environment3d", "fog3d", "indirect3d", "lighting3d", "lights", "post3d", "shadows3d", "tone3d",
        ]);
        expect(Object.keys(kindsOf("box3d"))).toEqual(expect.arrayContaining(["material3d", "materialLayers3d", "mask3d", "surface3d"]));
        expect(kindsOf("rect")).toEqual({});
    });

    it("says what each field is", () => {
        for (const [kind, { types = {}, every = [], fields = {} }] of Object.entries({ ...kindsOf("canvas3d"), ...kindsOf("box3d") })) {
            const silent = [...Object.values(types).flat(), ...every].filter((key) => !fields[key]);
            expect(silent, kind).toEqual([]);
        }
    });

    it("lists what the checks take", () => {
        const { lights, lighting3d, post3d, fog3d, environment3d } = kindsOf("canvas3d");
        const given = (keys: readonly string[]) => Object.fromEntries(keys.map((key) => [key, key === "source" ? "fn post(in: PostIn) -> vec4f { return in.color; }" : key === "uniforms" || key === "textures" || key === "buffers" ? {} : null]));
        for (const [type, keys] of Object.entries(lights.types!)) expect(lightIssues3D({ type, ...given(keys) }).filter((i) => i.includes("has no")), type).toEqual([]);
        for (const [type, keys] of Object.entries(lighting3d.types!)) expect(lightingIssue3D({ type, ...given(keys) }), type).toBeUndefined();
        for (const [prop, { list, types }] of Object.entries({ post: post3d, fog: fog3d, environment: environment3d })) {
            for (const [type, keys] of Object.entries(types!)) {
                const value = { type, ...given(keys) };
                const issues: ValidationIssue[] = [];
                checkStageProps({ [prop]: list ? [value] : value }, { [prop]: `${prop}3d` }, "", issues);
                expect(issues.filter((i) => i.message.includes("has no")), `${prop} ${type}`).toEqual([]);
            }
        }
    });
});

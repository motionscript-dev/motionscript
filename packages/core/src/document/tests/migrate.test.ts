import { describe, expect, it } from "vitest";

import { ClipInstance } from "@/runtime/clip-instance";
import { checkMaterialLayers3D } from "@/render3d/material-lit";
import { solidOf, Solid } from "@/render3d/solid/solid";
import { runtimeScope } from "@/runtime/document.fixtures";
import { resolveProjectDocument } from "@/runtime/session";

import {
    DOCUMENT_FORMAT_VERSION,
    DOCUMENT_MIGRATIONS,
    DocumentTooNewError,
    documentFormatVersion,
    migrateDocument,
    migrateDocumentWith,
    type DocumentMigration,
} from "../migrate";
import type { ProjectDocument } from "../project";
import type { StillDocument } from "../types";
import { validateDocument } from "../validate";

const OUTPUT = { viewport: { width: 100, height: 100 }, fps: 30 };
const still = (over: Record<string, unknown> = {}): StillDocument =>
    ({ kind: "still", nodes: [{ id: "a", type: "rect", parentId: null, layerOrder: 0, props: {} }], ...over }) as StillDocument;
const project = (clip: object, over: Record<string, unknown> = {}): ProjectDocument =>
    ({ kind: "project", name: "P", tracks: [{ id: "t", duration: 1, clip }], ...over }) as ProjectDocument;

describe("a document's format version", () => {
    it("started again at 1, so nothing a 0.x engine wrote is read, and has a step for each format since", () => {
        expect(DOCUMENT_FORMAT_VERSION).toBe(7);
        expect(DOCUMENT_MIGRATIONS.map((m) => m.from)).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it("is its formatVersion, or the current one when it has none", () => {
        expect(documentFormatVersion(still())).toBe(DOCUMENT_FORMAT_VERSION);
        expect(documentFormatVersion(still({ formatVersion: 1 }))).toBe(1);
        expect(documentFormatVersion(null)).toBe(DOCUMENT_FORMAT_VERSION);
    });

    it("must be a whole number from 1", () => {
        for (const bad of [0, -1, 1.5, "1"]) {
            expect(() => documentFormatVersion(still({ formatVersion: bad }))).toThrow(TypeError);
        }
    });

    it("is validated where present, and absent is fine", () => {
        expect(validateDocument(still()).valid).toBe(true);
        expect(validateDocument(still({ formatVersion: 1 })).valid).toBe(true);
        expect(validateDocument(still({ formatVersion: 0 })).issues.map((i) => i.path)).toEqual(["formatVersion"]);
        expect(validateDocument(still({ formatVersion: DOCUMENT_FORMAT_VERSION + 1 })).issues.map((i) => i.path)).toEqual(["formatVersion"]);
    });
});

describe("migrateDocument", () => {
    it("hands a current document back as it is, stamped or not", () => {
        for (const doc of [still(), still({ formatVersion: DOCUMENT_FORMAT_VERSION })]) {
            expect(migrateDocument(doc)).toEqual({ document: doc, from: DOCUMENT_FORMAT_VERSION, to: DOCUMENT_FORMAT_VERSION, changes: [] });
            expect(migrateDocument(doc).document).toBe(doc);
        }
    });

    it("refuses a document newer than the engine with a typed error", () => {
        const next = DOCUMENT_FORMAT_VERSION + 1;
        expect(() => migrateDocument(still({ formatVersion: next }))).toThrow(DocumentTooNewError);
        try {
            migrateDocument(project(still({ formatVersion: next })));
            expect.unreachable();
        } catch (error) {
            expect(error).toBeInstanceOf(DocumentTooNewError);
            expect([(error as DocumentTooNewError).version, (error as DocumentTooNewError).supported]).toEqual([next, DOCUMENT_FORMAT_VERSION]);
        }
    });

    it("passes anything that is not a document through for validation to describe", () => {
        expect(migrateDocument(null).document).toBeNull();
        expect(migrateDocument([1]).document).toEqual([1]);
    });
});

describe("the runner, over steps of its own", () => {
    // Format 1 → 2 renames `rect` rows to `box`; the project step names the project. Format 2 → 3 does nothing.
    const steps: DocumentMigration[] = [
        {
            from: 1,
            description: "rect became box",
            clip: (clip, note) => ({
                ...clip,
                nodes: (clip.nodes as { type: string }[]).map((n, i) => {
                    if (n.type !== "rect") return n;
                    note(`nodes[${i}].type`, "rect is box now");
                    return { ...n, type: "box" };
                }),
            }),
            project: (p, note) => {
                note("name", "named");
                return { ...p, name: `${p.name as string}!` };
            },
        },
        { from: 2, description: "nothing" },
    ];
    const run = (doc: unknown) => migrateDocumentWith(doc, steps, 3);
    const typesOf = (doc: unknown) => ((doc as StillDocument).nodes ?? []).map((n) => n.type);

    it("runs every step from the document's format, in order, and stamps the result", () => {
        const result = run(still({ formatVersion: 1 }));
        expect(typesOf(result.document)).toEqual(["box"]);
        expect((result.document as StillDocument).formatVersion).toBe(3);
        expect(result.changes).toEqual([{ from: 1, path: "nodes[0].type", message: "rect is box now" }]);
        expect(run(still({ formatVersion: 3 })).changes).toEqual([]);
    });

    it("reads a project's clip at the project's format unless the clip says its own", () => {
        const inherits = run(project(still(), { formatVersion: 3 })).document as ProjectDocument;
        expect(typesOf(inherits.tracks[0].clip)).toEqual(["rect"]);
        expect(inherits.tracks[0].clip.formatVersion).toBeUndefined();

        const own = run(project(still({ formatVersion: 1 }), { formatVersion: 3 })).document as ProjectDocument;
        expect(typesOf(own.tracks[0].clip)).toEqual(["box"]);
        expect(own.tracks[0].clip.formatVersion).toBe(3);
        expect(own.name).toBe("P");

        const old = run(project(still(), { formatVersion: 1 })).document as ProjectDocument;
        expect(old.name).toBe("P!");
        expect(old.formatVersion).toBe(3);
        expect(typesOf(old.tracks[0].clip)).toEqual(["box"]);
    });

    it("names a gap in the steps", () => {
        expect(() => migrateDocumentWith(still({ formatVersion: 1 }), [steps[1]], 3)).toThrow("No document migration from format 1 to 2.");
    });
});

describe("format 1 to 2: richtext rows become text rows", () => {
    const rich = (props: Record<string, unknown>) =>
        still({ formatVersion: 1, nodes: [{ id: "r", type: "richtext", parentId: null, layerOrder: 0, props }] });

    it("flattens the span tree into the text and one run per styled span, children inheriting", () => {
        const { document, changes } = migrateDocument(rich({
            fontSize: 44, fill: "white",
            spans: [
                { text: "Plain " },
                { text: "bold", fontWeight: 800, fill: "accent", children: [{ text: " and italic", fontStyle: "italic" }] },
                { text: "." },
            ],
        }));
        expect(document.nodes[0]).toEqual({
            id: "r", type: "text", parentId: null, layerOrder: 0,
            props: {
                fontSize: 44, fill: "white", text: "Plain bold and italic.",
                runs: [
                    { start: 6, end: 10, fontWeight: 800, fill: "accent" },
                    { start: 10, end: 21, fontWeight: 800, fill: "accent", fontStyle: "italic" },
                ],
            },
        });
        expect(document.formatVersion).toBe(DOCUMENT_FORMAT_VERSION);
        expect(changes.map((c) => c.path)).toEqual(["nodes[0].type"]);
    });

    it("takes a single span, and leaves runs off when no span styles anything", () => {
        expect(migrateDocument(rich({ spans: { text: "One" } })).document.nodes[0].props).toEqual({ text: "One" });
        expect(migrateDocument(rich({})).document.nodes[0].props).toEqual({ text: "" });
    });

    it("drops a command's spans, which a text has no prop for", () => {
        const doc = { ...rich({ spans: [] }), kind: "composition", commands: [
            { id: "c", type: "to", targetId: "r", at: 0, duration: 1, args: { spans: [{ text: "x" }], opacity: 0 } },
        ] };
        const { document, changes } = migrateDocument(doc as never) as { document: { commands: { args: unknown }[] }; changes: { path: string }[] };
        expect(document.commands[0].args).toEqual({ opacity: 0 });
        expect(changes.map((c) => c.path)).toEqual(["nodes[0].type", "commands[0].args.spans"]);
    });

    it("leaves a document with no richtext as it was, apart from its stamp", () => {
        const doc = still({ formatVersion: 1 });
        expect(migrateDocument(doc).document).toEqual({ ...doc, formatVersion: DOCUMENT_FORMAT_VERSION });
    });
});

describe("format 2 to 3", () => {
    it("drops the flash commands, which are gone", () => {
        const doc = { ...still({ formatVersion: 2 }), kind: "composition", commands: [
            { id: "f", type: "flash", targetId: "a", at: 0, duration: 1, args: { portion: 0.3 } },
            { id: "m", type: "fadeTo", targetId: "a", at: 1, duration: 1, args: { opacity: 0 } },
        ] };
        const { document, changes } = migrateDocument(doc as never) as { document: { commands: { id: string }[] }; changes: { path: string }[] };
        expect(document.commands.map((c) => c.id)).toEqual(["m"]);
        expect(changes.map((c) => c.path)).toEqual(["commands[0]"]);
    });
});

describe("format 3 to 4: the strengths of 3D lights", () => {
    const stage = (props: object, over: object = {}) => ({ ...still(), nodes: [{ id: "view", type: "canvas3d", parentId: null, layerOrder: 0, props }], ...over });
    const lit = { lights: [{ type: "ambient" }, { type: "sun", intensity: 2.4 }], exposure: 1 };
    const issues = (doc: object) => {
        const clip = resolveProjectDocument(doc as never, {}, OUTPUT).tracks[0].clip;
        const instance = new ClipInstance(clip, 1, runtimeScope());
        instance.build();
        return instance.issues();
    };

    it("says once that they have a new scale, and changes nothing", () => {
        const doc = stage(lit, { formatVersion: 3 });
        const { document, changes } = migrateDocument(doc as never) as { document: { nodes: unknown }; changes: unknown[] };
        expect(document.nodes).toBe(doc.nodes);
        expect(changes).toEqual([{ from: 3, path: "nodes[0]", message: expect.stringContaining("`intensity` 1 is a well lit subject now"), nodeId: "view" }]);
        expect(issues(doc)).toEqual([{ code: "older-format", type: "canvas3d", nodeId: "view", message: expect.stringMatching(/may look far too bright\. Set them again, then write `"formatVersion": 4` at the top/) }]);
        expect(issues(project(stage(lit), { formatVersion: 1 }))).toHaveLength(1);
    });

    it("says it of a light a command brings", () => {
        const doc = stage({}, { kind: "composition", formatVersion: 2, commands: [{ id: "c", type: "to", targetId: "view", at: 0, args: { lights: lit.lights } }] });
        expect(issues(doc).map((issue) => [issue.code, issue.nodeId])).toEqual([["older-format", "view"]]);
    });

    it("says nothing of a document of this format, of none, or without lights", () => {
        for (const doc of [stage(lit), stage(lit, { formatVersion: DOCUMENT_FORMAT_VERSION }), stage({ lights: [] }, { formatVersion: 3 })]) expect(issues(doc)).toEqual([]);
        const { document } = migrateDocument(stage(lit, { formatVersion: 3 }) as never);
        expect(issues(JSON.parse(JSON.stringify(document)))).toEqual([]);
    });
});

describe("format 6 to 7: motion blur is an attribute", () => {
    const row = (id: string, props: object, type = "rect") => ({ id, type, parentId: null, layerOrder: 0, props });
    const blur = (over: object = {}) => ({ type: "motionBlur", length: 50, alignment: "centered", samples: 16, strength: 1, axis: "both", ...over });
    const migrated = (nodes: object[], commands: object[] = []) =>
        migrateDocument({ ...still({ formatVersion: 6 }), kind: "composition", nodes, commands } as never) as unknown as { document: { nodes: { props: unknown }[]; commands: { args: unknown }[] }; changes: unknown[] };

    it("takes the effect out of the list, in degrees", () => {
        const { document, changes } = migrated([
            row("a", { effects: [{ type: "invert" }, blur()] }),
            row("b", { effects: [blur({ length: 100, strength: 2, axis: "x", alignment: "behind" })] }),
            row("c", { effects: [{ type: "invert" }] }),
        ]);
        expect(document.nodes.map((n) => n.props)).toEqual([
            { effects: [{ type: "invert" }], motionBlur: 180 },
            { effects: [], motionBlur: { amount: 720, y: 0, alignment: "behind" } },
            { effects: [{ type: "invert" }] },
        ]);
        expect(changes).toHaveLength(2);
    });

    it("animates it as the lists did, to none where a list had none", () => {
        const { document } = migrated([row("a", { effects: [] })], [
            { id: "c1", type: "to", targetId: "a", at: 0, args: { x: 3, effects: [blur({ length: 20 })] } },
            { id: "c2", type: "to", targetId: "a", at: 1, args: { effects: [] } },
            { id: "c3", type: "to", targetId: "a", at: 2, args: { x: 0 } },
        ]);
        expect(document.nodes[0].props).toEqual({ effects: [], motionBlur: 0 });
        expect(document.commands.map((c) => c.args)).toEqual([{ x: 3, effects: [], motionBlur: 72 }, { effects: [], motionBlur: 0 }, { x: 0 }]);
    });

    it("says a 3D viewport's shutter the same way, and leaves another node's alone", () => {
        const { document } = migrated([row("a", { shutter: 90 }, "canvas3d"), row("b", { shutter: 90 }, "camera")], [{ id: "c1", type: "to", targetId: "a", at: 0, args: { shutter: 0 } }]);
        expect(document.nodes.map((n) => n.props)).toEqual([{ motionBlur: 90 }, { shutter: 90 }]);
        expect(document.commands[0].args).toEqual({ motionBlur: 0 });
    });
});

describe("format 5 to 6: lighting, and the parts that were presets of others", () => {
    const row = (type: string, props: object, id = "a") => ({ id, type, parentId: null, layerOrder: 0, props });
    const migrated = (nodes: object[], commands: object[] = []) =>
        migrateDocument({ ...still({ formatVersion: 5 }), kind: "composition", nodes, commands } as never) as unknown as { document: { nodes: { type: string; props: unknown }[]; commands: { args: unknown }[] }; changes: unknown[] };

    it("says a material's shading as its lighting, wherever a material is", () => {
        const bands = { type: "data", data: [0, 255] };
        const { document, changes } = migrated([
            row("box3d", { fill: "red", shading: "unlit" }),
            row("mesh3d", { material: { shading: "toon", ramp: bands }, parts: { lid: { shading: "lit" } } }, "b"),
            row("geoGlobe", { shading: "flat", finish: { shading: "unlit" } }, "c"),
        ], [{ id: "c1", type: "materialTo", targetId: "b", at: 0, args: { material: { shading: "unlit" } } }]);
        expect(document.nodes.map((n) => n.props)).toEqual([
            { fill: "red", lighting: { type: "unlit" } },
            { material: { lighting: { type: "toon", ramp: bands } }, parts: { lid: { lighting: { type: "realistic" } } } },
            { shading: "flat", finish: { lighting: { type: "unlit" } } },
        ]);
        expect(document.commands[0].args).toEqual({ material: { lighting: { type: "unlit" } } });
        expect(changes).toHaveLength(4);
    });

    it("draws a part that is gone as the one it was made of", () => {
        const { document } = migrated([
            row("hexagon", { width: 80 }), row("torus-knot3d", { x: 1, radius: 2, windings: [3, 5] }, "b"),
            row("numberPlane", { xRange: [0, 4], grid: false }, "c"), row("latexMatrix", { entries: [["1", "0"], ["0", "1"]], brackets: "round", fontSize: 40 }, "d"),
        ]);
        expect(document.nodes.map(({ type, props }) => [type, props])).toEqual([
            ["polygon", { width: 80, sides: 6 }],
            ["mesh3d", { x: 1, geometry: { type: "solid", v: 1, root: "torusKnot", nodes: { torusKnot: { op: "torusKnot", radius: 2, windings: [3, 5] } } } }],
            ["axes2d", { squareUnits: true, stroke: { weight: 2, fill: "#9ca3af", align: "center" }, xRange: [0, 4] }],
            ["latex", { fontSize: 40, latex: String.raw`\begin{pmatrix} 1 & 0 \\ 0 & 1 \end{pmatrix}` }],
        ]);
        const { geometry } = document.nodes[1].props as { geometry: never };
        expect(solidOf(geometry).bounds).toEqual(Solid.torusKnot({ radius: 2, windings: [3, 5] }).bounds);
    });

    it("says a word and the settings beside it as one value", () => {
        const { document } = migrated([
            row("canvas3d", { tone: "agx", shadows: "high", fog: { type: "none" }, environment: { type: "none" } }), row("canvas3d", { tone: "none", shadows: "medium" }, "b"),
            row("canvas3d", { shadows: { enabled: false, quality: "low" } }, "c"), row("canvas3d", { shadows: { enabled: true, quality: "low" } }, "d"),
            row("box3d", { shadow: "receive" }, "e"), row("box3d", { shadow: "cast" }, "f"),
        ]);
        expect(document.nodes.map((n) => n.props)).toEqual([
            { tone: { type: "agx" }, shadows: { quality: "high" }, fog: null, environment: null }, { tone: null, shadows: true },
            { shadows: false }, { shadows: { quality: "low" } }, { shadow: { cast: false, receive: true } }, { shadow: { cast: true, receive: false } },
        ]);
    });

    it("says where a material layer lies as its mask, and draws it the same", () => {
        const material = { fill: "red" };
        const old = [
            { material }, { where: "all", pattern: "even", material }, { where: "rim", spread: 0.2, material }, { where: "bottom", pattern: "noise", scale: 3, seed: 2, material },
            { where: "edges", width: 0.01, softness: 0.1, height: -0.001, material }, { where: "edges", scale: 40, material }, { where: "creases", pattern: "even", material },
            { where: "top", pattern: "picture", picture: "moss.png", scale: 2, material }, { pattern: "noise", material },
        ];
        const { document } = migrated([row("mesh3d", { material: { layers: old } }), row("mesh3d", { parts: { lid: { layers: old } } }, "b")]);
        const layers = (document.nodes[0].props as { material: { layers: object[] } }).material.layers;
        expect((document.nodes[1].props as { parts: { lid: { layers: object[] } } }).parts.lid.layers).toEqual(layers);
        expect(layers).toEqual([
            { material }, { material }, { mask: { type: "rim", spread: 0.2 }, material }, { mask: [{ type: "bottom" }, { type: "noise", scale: 3, seed: 2 }], material },
            { mask: { type: "edges", width: 0.01, softness: 0.1 }, height: -0.001, material }, { mask: { type: "edges", noise: { scale: 40 } }, material }, { mask: { type: "creases", noise: null }, material },
            { mask: [{ type: "top" }, { type: "picture", picture: "moss.png", scale: 2 }], material }, { mask: { type: "noise" }, material },
        ]);
        const drawn = checkMaterialLayers3D([...layers.slice(2), layers[0]]);
        expect(drawn.issues).toEqual([]);
        expect([...drawn.layers].reverse().map(({ where, pattern, scale, seed }) => [where, pattern, scale, seed])).toEqual([
            ["rim", "even", 4, 0], ["bottom", "noise", 3, 2], ["edges", "noise", -1, 0], ["edges", "noise", 40, 0], ["creases", "even", -1, 0],
            ["top", "picture", 2, 0], ["all", "noise", 4, 0], ["all", "even", 4, 0],
        ]);
    });

    it("says a number's format as one value, and a command's from what it was then", () => {
        const { document } = migrated(
            [row("number", { value: 3, format: "currency", currencySymbol: "€", fractionDigits: 2 }), row("number", { format: "custom", customPattern: "0 kg", grouped: false }, "b"), row("number", { value: 1 }, "c")],
            [{ id: "2", type: "to", targetId: "a", at: 4, args: { format: "percent" } }, { id: "1", type: "to", targetId: "a", at: 1, args: { fractionDigits: 0, value: 9 } }, { id: "3", type: "countTo", targetId: "a", at: 5, args: { value: 2 } }],
        );
        expect(document.nodes.map((n) => n.props)).toEqual([{ value: 3, format: { type: "currency", symbol: "€", fractionDigits: 2 } }, { format: { type: "pattern", pattern: "0 kg" } }, { value: 1 }]);
        expect(document.commands.map((c) => c.args)).toEqual([{ format: { type: "percent", fractionDigits: 0 } }, { value: 9, format: { type: "currency", symbol: "€", fractionDigits: 0 } }, { value: 2 }]);
    });

    it("says \"none\" as null where it was one of a setting's words, and nowhere else", () => {
        const { document } = migrated([
            row("text", { text: "none", textDecoration: "none", textCase: "none", runs: [{ start: 0, end: 1, textDecoration: "none" }] }),
            row("rect", { variant: "none", finish: "none", fill: { type: "video", src: "none", loop: "none" }, effects: [{ type: "glow", tint: "none" }, { type: "bitCrush", palette: "none" }] }, "b"),
            row("parallax", { wrap: "none" }, "c"), row("barChart", { stack: "none", style: { legend: "none", values: "none" } }, "d"), row("pieChart", { labelMode: "none", style: { labelPlacement: "none" } }, "e"),
            row("mesh3d", { geometry: { type: "solid", root: "a", nodes: { a: { op: "along", of: "b", align: "none" } } }, material: { blend: "none" } }, "f"),
            row("myNode", { wrap: "none", stack: "none", mode: "none" }, "g"),
        ]);
        expect(document.nodes.map((n) => n.props)).toEqual([
            { text: "none", textDecoration: null, textCase: null, runs: [{ start: 0, end: 1, textDecoration: null }] },
            { variant: null, finish: null, fill: { type: "video", src: "none", loop: null }, effects: [{ type: "glow", tint: null }, { type: "bitCrush", palette: null }] },
            { wrap: null }, { stack: null, style: { legend: null, values: null } }, { labelMode: null, style: { labelPlacement: null } },
            { geometry: { type: "solid", root: "a", nodes: { a: { op: "along", of: "b", align: null } } }, material: { blend: "none" } },
            { wrap: "none", stack: "none", mode: "none" },
        ]);
    });

    it("leaves a document with none of it, and one that is written so already", () => {
        const now = [row("rect", { fill: "red" }), row("number", { format: { type: "currency" } }, "b"), row("canvas3d", { tone: { type: "agx" }, shadows: { quality: "low" }, fog: null }, "c"), row("box3d", { shadow: { cast: false }, material: { layers: [{ mask: { type: "edges" }, material: {} }] } }, "d")];
        expect(migrated(now).changes).toEqual([]);
    });
});

describe("format 4 to 5: a 3D graph is an object in a scene", () => {
    const row = (id: string, type: string, parentId: string | null, props: object = {}) => ({ id, type, parentId, layerOrder: 0, props });
    const migrated = (nodes: object[], commands: object[] = []) => {
        const { document, changes } = migrateDocument({ ...still({ formatVersion: 4 }), kind: "composition", nodes, commands } as never) as unknown as {
            document: { nodes: Record<string, unknown>[]; commands: Record<string, unknown>[] }; changes: unknown[];
        };
        return { ...document, changes };
    };

    it("puts it in a canvas3d that keeps its id, its place and its camera", () => {
        const { nodes, changes } = migrated([row("g", "axes3d", null, { x: 40, width: 800, distance: 14, xRange: [0, 5], color: "red" })]);
        expect(nodes).toEqual([
            row("g", "canvas3d", null, { x: 40, width: 800, distance: 14, ground: false, tone: null, indirect: false }),
            row("g-graph", "axes3d", "g", { material: { lighting: { type: "unlit" } }, xRange: [0, 5], fill: "red" }),
        ]);
        // The step, and the next one, which says the stage's tone and the graph's lighting.
        expect(changes).toHaveLength(3);
    });

    it("rules it with a stroke where it had a grid", () => {
        const grid = (props: object) => (migrated([row("g", "axes3d", null, props)]).nodes[1].props as { gridStroke?: unknown }).gridStroke;
        expect(grid({ grid: true, gridLineColor: "blue" })).toEqual([{ fill: "blue", weight: 12 }]);
        expect(grid({ gridLineColor: "blue" })).toBeUndefined();
    });

    it("moves what stood in the graph into it, and leaves what lay over it", () => {
        const { nodes } = migrated([row("g", "axes3d", null), row("ball", "sphere3d", "g"), row("knot", "torus-knot3d", "g"), row("title", "text", "g"), row("inner", "box3d", "ball")]);
        expect(nodes.map(({ id, parentId }) => [id, parentId])).toEqual([["g", null], ["g-graph", "g"], ["ball", "g-graph"], ["knot", "g-graph"], ["title", "g"], ["inner", "ball"]]);
    });

    it("sends each command to the one it is about, and a tween of both to both", () => {
        const command = (id: string, type: string, args: object) => ({ id, type, targetId: "g", at: 1, duration: 2, args });
        const { commands } = migrated([row("g", "axes3d", null), row("g-graph", "rect", null)], [
            command("a", "orbitTo", { azimuth: 40 }), command("b", "rangeTo", { xRange: [0, 9] }), command("c", "to", { opacity: 0, thickness: 0.1, color: "red" }),
            command("d", "to", { distance: 9 }),
        ]);
        expect(commands).toEqual([
            command("a", "orbitTo", { azimuth: 40 }), { ...command("b", "rangeTo", { xRange: [0, 9] }), targetId: "g-graph-" }, command("c", "to", { opacity: 0 }),
            { ...command("c-graph", "to", { thickness: 0.1, fill: "red" }), targetId: "g-graph-" }, command("d", "to", { distance: 9 }),
        ]);
    });

    it("leaves a graph that is in a scene already, and a document without one", () => {
        const nodes = [row("scene", "canvas3d", null), row("g", "axes3d", "scene")];
        expect(migrated(nodes)).toMatchObject({ nodes, changes: [] });
        expect(migrated([row("a", "rect", null)]).changes).toEqual([]);
    });
});

describe("opening a document", () => {
    it("plays a current document as it was given", () => {
        const clip = still();
        expect(resolveProjectDocument(clip, {}, OUTPUT).tracks[0].clip).toBe(clip);
    });

    it("refuses a newer format with DocumentTooNewError", () => {
        expect(() => resolveProjectDocument(still({ formatVersion: DOCUMENT_FORMAT_VERSION + 1 }), {}, OUTPUT))
            .toThrow(DocumentTooNewError);
    });
});

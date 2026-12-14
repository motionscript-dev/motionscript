import { describe, expect, it } from "vitest";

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
        expect(DOCUMENT_FORMAT_VERSION).toBe(3);
        expect(DOCUMENT_MIGRATIONS.map((m) => m.from)).toEqual([1, 2]);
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
        expect(document.formatVersion).toBe(3);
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
        expect(migrateDocument(doc).document).toEqual({ ...doc, formatVersion: 3 });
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

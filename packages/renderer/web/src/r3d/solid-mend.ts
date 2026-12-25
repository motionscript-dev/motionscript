// What is drawn of a solid that has a wrong step: all of it but that step, where the step only finishes what is there
// already. A form, a cut, a copy or a place is never left out, since what is left would be another thing.

import { type BuildSolid, type MadeSolid, madeSolid, type StepNote } from "./modeler";

/** Steps that work on the surface or the edges of a whole form. `shell`, `bend` and the like make another one. */
const FINISHES: ReadonlySet<unknown> = new Set(["bevel", "inset", "displace", "subdivide", "simplify"]);
/** The same among a sculpture's edits. `pull` is a form, since horns and noses are made with it. */
const TOUCHES: ReadonlySet<unknown> = new Set(["inflate", "flatten", "pinch", "crease", "groove", "smooth", "noise", "stamp", "paint"]);
/** What a step says beside its work, which stays. */
const KEPT = ["position", "rotation", "scale", "mirror", "part", "uv", "crease"];
/** How much longer triangles get, in turn, until a sculpture is within the work one may take. */
const LONGER = [1.4, 2, 2.8, 4, 5.6, 8];
/** Smoothings are left out before triangles get longer than this. */
const STILL_FINE = 2;
/** Builds at most. Each tells of up to 20 mistakes, so a loop that makes 100 wrong creases is still mended. */
const MOST = 24;

/** What a drawn solid lacks. */
export interface Lack extends StepNote {
    /** A step it is drawn without, or triangles longer than it asks for. */
    what: "step" | "fineness";
}

type Bag = Record<string, unknown>;
interface Sculpture {
    /** As written. */
    detail: number | undefined;
    longer: number;
}

const isBag = (v: unknown): v is Bag => typeof v === "object" && v !== null && !Array.isArray(v);

/** The mesh of a recipe, and what it lacks. Where what is wrong can't be left out there is no mesh, and all is told. */
export function mendedSolid(key: string, build: BuildSolid): MadeSolid {
    let made = madeSolid(key, build(key));
    if (made.mesh || made.issues.length === 0) return made;
    const recipe = JSON.parse(key) as unknown;
    if (!isBag(recipe) || !isBag(recipe.nodes)) return made;
    const nodes = recipe.nodes, lacks = new Map<string, Lack>(), sculptures = new Map<string, Sculpture>();
    for (let built = 1; !made.mesh; built++) {
        for (const issue of made.issues) {
            const step = issue.step === null ? undefined : nodes[issue.step];
            const done = built < MOST && isBag(step) && (step.op === "sculpt" ? mendSculpture(issue, step, sculptures, lacks) : leaveOut(issue, step, nodes, lacks));
            if (!done) return { ...made, issues: [issue, ...made.issues.filter((i) => i !== issue), ...[...lacks.values()].filter((l) => l.what === "step")] };
        }
        made = madeSolid(key, build(JSON.stringify(recipe)));
    }
    return { ...made, lacks: [...lacks.values()] };
}

function leaveOut(issue: StepNote, step: Bag, nodes: Bag, lacks: Map<string, Lack>): boolean {
    if (!FINISHES.has(step.op)) {
        // Every wrong field of a step is told by itself, and the first of them left it out.
        const said = [...lacks.values()].find((l) => l.step === issue.step);
        if (!said || step.op !== "group") return false;
        lacks.set(`${issue.step}|${issue.message}`, { ...issue, what: "step" });
        return true;
    }
    if (typeof step.of !== "string") return false;
    nodes[issue.step!] = { op: "group", of: [step.of], ...Object.fromEntries(KEPT.filter((k) => step[k] !== undefined).map((k) => [k, step[k]])) };
    lacks.set(`${issue.step}|${issue.message}`, { ...issue, what: "step" });
    return true;
}

const EDIT = /^edit (\d+)(?: `.*?`)?: /;

/** The edit a message is about, with the list it stands in. */
function editOf(step: Bag, message: string): { edits: unknown[]; at: number } | null {
    let edits = step.edits, rest = message, found: { edits: unknown[]; at: number } | null = null;
    for (let m = EDIT.exec(rest); m && Array.isArray(edits); m = EDIT.exec(rest)) {
        found = { edits, at: Number(m[1]) - 1 };
        const edit: unknown = edits[found.at];
        edits = isBag(edit) ? edit.edits : undefined;
        rest = rest.slice(m[0].length);
    }
    return found && isBag(found.edits[found.at]) && !/^it must be an object/.test(rest) ? found : null;
}

/** An edit that makes nothing, so that the ones after it keep their numbers. */
const nothing = (edit: Bag): Bag => ({ op: "sphere", radius: 0, ...(typeof edit.name === "string" && { name: edit.name }) });

function mendSculpture(issue: StepNote, step: Bag, sculptures: Map<string, Sculpture>, lacks: Map<string, Lack>): boolean {
    const found = editOf(step, issue.message);
    if (found) {
        const edit = found.edits[found.at] as Bag, key = `${issue.step}|${issue.message}`;
        const gone = edit.op === "sphere" && edit.radius === 0 && [...lacks.values()].some((l) => l.step === issue.step);
        // What is laid on a surface is a detail of the form it lies on.
        if (!gone && !TOUCHES.has(edit.op) && edit.onto === undefined) return false;
        found.edits[found.at] = nothing(edit);
        lacks.set(key, { ...issue, what: "step" });
        return true;
    }
    if (!/make `detail` larger/.test(issue.message)) return false;
    const name = issue.step!;
    let s = sculptures.get(name);
    if (!s) sculptures.set(name, (s = { detail: typeof step.detail === "number" ? step.detail : undefined, longer: 1 }));
    const smooth = lastSmooth(step.edits), next = LONGER.find((l) => l > s.longer);
    if (s.detail !== undefined && next !== undefined && (next <= STILL_FINE || !smooth)) {
        lengthen(step, next / s.longer);
        s.longer = next;
        const most = /, most of it for .*?(?=;)/.exec(issue.message)?.[0] ?? "";
        lacks.set(`${name}|fineness`, {
            step: name, what: "fineness",
            message: `with a \`detail\` of ${s.detail} it takes up to ${rounded(next * next)} times the work one solid may take${most}; its triangles are ${rounded(s.detail * next)} long here. Say \`"detail": ${rounded(s.detail * next)}\`, or leave it out and give a small \`detail\` only to the edits that need one`,
        });
        return true;
    }
    if (!smooth) return false;
    const { edits, at, said } = smooth, tried = s.longer;
    if (s.detail !== undefined) {
        lengthen(step, 1 / s.longer);
        s.longer = 1;
        lacks.delete(`${name}|fineness`);
    }
    edits[at] = nothing(edits[at] as Bag);
    lacks.set(`${name}|${said}`, {
        step: name, what: "step",
        message: `${said}: with it the sculpture takes ${s.detail === undefined ? "more work than one solid may take, even with triangles 6 times as long as its size asks for" : `over ${rounded(tried * tried)} times the work one solid may take`}, since a \`smooth\` looks at all edits before it many times over. Give it a smaller \`radius\`, or soften seams with a larger \`blend\` on the forms instead`,
    });
    return true;
}

/** The last one, which goes over all the others. */
function lastSmooth(edits: unknown, outer = ""): { edits: unknown[]; at: number; said: string } | null {
    if (!Array.isArray(edits)) return null;
    for (let at = edits.length - 1; at >= 0; at--) {
        const edit = edits[at] as unknown;
        if (!isBag(edit)) continue;
        const said = `${outer}edit ${at + 1}${typeof edit.name === "string" ? ` \`${edit.name}\`` : ""}`;
        if (edit.op === "smooth") return { edits, at, said };
        const inner = lastSmooth(edit.edits, `${said}: `);
        if (inner) return inner;
    }
    return null;
}

function lengthen(of: Bag, by: number): void {
    if (typeof of.detail === "number") of.detail = Number((of.detail * by).toPrecision(12));
    if (Array.isArray(of.edits)) for (const edit of of.edits) if (isBag(edit)) lengthen(edit, by);
}

const rounded = (v: number) => Number(v.toPrecision(2));

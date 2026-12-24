import {
    STAGE_ENVIRONMENT_FIELDS, STAGE_ENVIRONMENT_TYPES, STAGE_FOG_FIELDS, STAGE_FOG_TYPES, STAGE_POST_FIELDS, STAGE_POST_TYPES,
} from "@/components/modules/stage-kinds3d";
import { NO_DOF, TWO_LENSES } from "@/render3d/leftovers3d";
import { lightIssues3D } from "@/render3d/light";
import { STUDIO_LAYOUT_NAMES } from "@/render3d/studio";
import { expressionOps } from "./expression/ops";
import type { ValidationIssue } from "./validate";

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The props a 3D stage reads as one JSON entry each, by the kind its type describes them as. */
export const STAGE_KINDS = { lights: "lights", environment: "environment3d", fog: "fog3d", post: "post3d" } as const;

function checkStageItem(
    item: unknown,
    path: string,
    what: string,
    types: readonly string[],
    fields: Readonly<Record<string, readonly string[]>>,
    issues: ValidationIssue[],
): void {
    if (isPlainObject(item) && item.preset === "studio" && what === "environment") {
        issues.push({ path: `${path}.preset`, message: 'an environment has no "preset" any more: write { type: "studio" }.' });
        return;
    }
    if (isPlainObject(item) && item.type === "dof") {
        issues.push({ path, message: NO_DOF });
        return;
    }
    if (!isPlainObject(item) || typeof item.type !== "string") {
        issues.push({ path, message: `${what} must be an object with a \`type\`: one of ${types.join(", ")}.` });
        return;
    }
    if (!types.includes(item.type)) {
        issues.push({ path: `${path}.type`, message: `${what} type must be one of ${types.join(", ")} (got ${JSON.stringify(item.type)}).` });
        return;
    }
    const own = fields[item.type] ?? [];
    for (const [field, value] of Object.entries(item)) {
        if (field === "type" || value === undefined) continue;
        if (own.includes(field) && expressionOps.isSource(value)) continue;
        if (!own.includes(field)) {
            issues.push({ path: `${path}.${field}`, message: `a ${item.type} ${what} has no "${field}": it takes ${own.join(", ") || "nothing else"}.` });
        } else if (["intensity", "rotation", "blur", "strength", "radius", "threshold", "thickness", "reach", "near", "far", "density", "steps"].includes(field) && (typeof value !== "number" || !Number.isFinite(value))) {
            issues.push({ path: `${path}.${field}`, message: `${field} must be a finite number (got ${JSON.stringify(value)}).` });
        } else if (field === "layout" && !STUDIO_LAYOUT_NAMES.includes(value as never)) {
            issues.push({ path: `${path}.layout`, message: `a studio's layout must be one of ${STUDIO_LAYOUT_NAMES.join(", ")} (got ${JSON.stringify(value)}).` });
        } else if (field === "panels") {
            checkStudioPanels(value, `${path}.panels`, issues);
        } else if ((field === "floor" || field === "backdrop") && !isColor(value)) {
            issues.push({ path: `${path}.${field}`, message: `a studio's ${field} must be ${A_COLOR} (got ${JSON.stringify(value)}).` });
        } else if ((field === "sun" || field === "background") && typeof value !== "boolean") {
            issues.push({ path: `${path}.${field}`, message: `${field} must be true or false (got ${JSON.stringify(value)}).` });
        }
    }
}

const A_COLOR = "a colour: a CSS string, or [r, g, b, a] of 0 to 1";

function isColor(value: unknown): boolean {
    return typeof value === "string" || (Array.isArray(value) && value.length === 4 && value.every(Number.isFinite));
}

function isVector3(value: unknown): boolean {
    const isAxis = (v: unknown) => Number.isFinite(v) || expressionOps.isSource(v);
    if (Array.isArray(value)) return value.length === 3 && value.every(isAxis);
    return isAxis(value) || (isPlainObject(value) && ["x", "y", "z"].every((axis) => isAxis(value[axis])));
}

const PANEL_FIELDS = ["position", "width", "height", "color", "intensity", "softness"];

function checkStudioPanels(panels: unknown, path: string, issues: ValidationIssue[]): void {
    if (!Array.isArray(panels)) {
        issues.push({ path, message: "panels must be a list of a studio's lights." });
        return;
    }
    panels.forEach((panel: unknown, i) => {
        const at = `${path}[${i}]`;
        if (!isPlainObject(panel)) {
            issues.push({ path: at, message: "a panel must be an object with a `position`, a `width` and a `height`." });
            return;
        }
        if (!isVector3(panel.position)) {
            issues.push({ path: `${at}.position`, message: `a panel needs a position, [x, y, z] (got ${JSON.stringify(panel.position)}).` });
        }
        if (panel.color !== undefined && !isColor(panel.color)) {
            issues.push({ path: `${at}.color`, message: `a panel's color must be ${A_COLOR} (got ${JSON.stringify(panel.color)}).` });
        }
        for (const field of Object.keys(panel)) {
            if (!PANEL_FIELDS.includes(field)) issues.push({ path: `${at}.${field}`, message: `a panel has no "${field}": it takes ${PANEL_FIELDS.join(", ")}.` });
        }
        for (const field of ["width", "height", "intensity", "softness"]) {
            const value = panel[field], needed = field === "width" || field === "height", most = field === "softness" ? 1 : Infinity;
            if (value === undefined ? needed : !expressionOps.isSource(value) && (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > most)) {
                issues.push({ path: `${at}.${field}`, message: `a panel's ${field} must be a number, ${field === "softness" ? "0 to 1" : "0 or more"} (got ${JSON.stringify(value)}).` });
            }
        }
    });
}

/** What an `environment` and a `fog` took in engine 1: a colour, a fill or a list of them. The component's `removed` says so where it is applied. */
function isFill(value: unknown): boolean {
    return typeof value === "string" || Array.isArray(value) || (isPlainObject(value) && typeof value.type === "string" && /fill|gradient|solid|color/i.test(value.type));
}

/** A 3D stage's lens, `lights`, `environment`, `fog` and `post`, checked against what the renderer draws. */
export function checkStageProps(props: Record<string, unknown>, kinds: Readonly<Record<string, string>>, path: string, issues: ValidationIssue[]): void {
    const given = (key: string) => props[key] !== undefined && props[key] !== null;
    if (given("lens") && given("fov")) issues.push({ path: `${path}.lens`, message: TWO_LENSES });
    for (const [prop, kind] of Object.entries(kinds)) {
        const value = props[prop];
        if (value === undefined || value === null || expressionOps.isSource(value)) continue;
        const at = `${path}.${prop}`;
        if ((kind === "environment3d" || kind === "fog3d") && isFill(value)) continue;
        if (kind === "environment3d") checkStageItem(value, at, "environment", STAGE_ENVIRONMENT_TYPES, STAGE_ENVIRONMENT_FIELDS, issues);
        else if (kind === "fog3d") checkStageItem(value, at, "fog", STAGE_FOG_TYPES, STAGE_FOG_FIELDS, issues);
        else if (kind === "lights") {
            if (!Array.isArray(value)) issues.push({ path: at, message: "lights is a list." });
            else value.forEach((light: unknown, i) => issues.push(...lightIssues3D(light, expressionOps.isSource).map((message) => ({ path: `${at}[${i}]`, message }))));
        } else if (kind === "post3d") {
            const list = Array.isArray(value) ? value : [value];
            list.forEach((pass: unknown, i: number) => checkStageItem(pass, Array.isArray(value) ? `${at}[${i}]` : at, "post pass", STAGE_POST_TYPES, STAGE_POST_FIELDS, issues));
        }
    }
}

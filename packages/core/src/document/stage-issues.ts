import {
    PANEL_FITS, STAGE_ENVIRONMENT_FIELDS, STAGE_FIELD_FITS, STAGE_FOG_FIELDS, STAGE_POST_FIELDS, STAGE_POST_TYPES,
} from "@/components/modules/stage-kinds3d";
import { isComputed3D, misfit3D, shown3D, type Fit3D } from "@/render3d/fits3d";
import { NO_PASS, TWO_LENSES } from "@/render3d/leftovers3d";
import { lightIssues3D } from "@/render3d/light";
import { expressionOps } from "./expression/ops";
import type { ValidationIssue } from "./validate";

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** What was expected of `value`; nothing where a formula makes it, or a part of it. */
const misfit = (fit: Fit3D | undefined, value: unknown) => (isComputed3D(value, expressionOps.isSource) ? undefined : misfit3D(fit, value));

function checkStageItem(
    item: unknown,
    path: string,
    what: string,
    types: readonly string[],
    fields: Readonly<Record<string, readonly string[]>>,
    issues: ValidationIssue[],
): void {
    if (isPlainObject(item) && typeof item.type === "string" && Object.hasOwn(NO_PASS, item.type)) {
        issues.push({ path, message: NO_PASS[item.type] });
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
        if (!own.includes(field)) {
            issues.push({ path: `${path}.${field}`, message: `a ${item.type} ${what} has no "${field}": it takes ${own.join(", ") || "nothing else"}.` });
        } else if (field === "panels") {
            checkStudioPanels(value, `${path}.panels`, issues);
        } else {
            const wants = misfit(STAGE_FIELD_FITS[field], value);
            if (wants) issues.push({ path: `${path}.${field}`, message: `it is ${wants}, not ${shown3D(value)}. Its default stands.` });
        }
    }
}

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
        for (const [field, value] of Object.entries(panel)) {
            if (!Object.hasOwn(PANEL_FITS, field)) {
                issues.push({ path: `${at}.${field}`, message: `a panel has no "${field}": it takes ${Object.keys(PANEL_FITS).join(", ")}.` });
                continue;
            }
            const wants = misfit(PANEL_FITS[field], value);
            if (wants) issues.push({ path: `${at}.${field}`, message: `it is ${wants}, not ${shown3D(value)}.` });
        }
        for (const field of ["position", "width", "height"]) {
            if (panel[field] === undefined || panel[field] === null) issues.push({ path: `${at}.${field}`, message: `a panel needs a \`${field}\`, or it is left out.` });
        }
    });
}

/** A 3D stage's lens, `lights`, `environment`, `fog` and `post`, checked against what the renderer draws. */
export function checkStageProps(props: Record<string, unknown>, kinds: Readonly<Record<string, string>>, path: string, issues: ValidationIssue[]): void {
    const given = (key: string) => props[key] !== undefined && props[key] !== null;
    if (given("lens") && given("fov")) issues.push({ path: `${path}.lens`, message: TWO_LENSES });
    for (const [prop, kind] of Object.entries(kinds)) {
        const value = props[prop];
        if (value === undefined || value === null || expressionOps.isSource(value)) continue;
        const at = `${path}.${prop}`;
        if (kind === "environment3d") checkStageItem(value, at, "environment", Object.keys(STAGE_ENVIRONMENT_FIELDS), STAGE_ENVIRONMENT_FIELDS, issues);
        else if (kind === "fog3d") checkStageItem(value, at, "fog", Object.keys(STAGE_FOG_FIELDS), STAGE_FOG_FIELDS, issues);
        else if (kind === "lights") {
            if (Array.isArray(value)) value.forEach((light: unknown, i) => issues.push(...lightIssues3D(light, expressionOps.isSource).map((message) => ({ path: `${at}[${i}]`, message }))));
        } else if (kind === "post3d") {
            const list = Array.isArray(value) ? value : [value];
            list.forEach((pass: unknown, i: number) => checkStageItem(pass, Array.isArray(value) ? `${at}[${i}]` : at, "post pass", STAGE_POST_TYPES, STAGE_POST_FIELDS, issues));
        }
    }
}

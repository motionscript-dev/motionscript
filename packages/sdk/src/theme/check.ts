import { currentTheme } from "./current";
import { resolveColors } from "./colors";
import { mergeTheme } from "./merge";
import { paintColor } from "./paint";
import { slugPattern } from "./slug";
import {
    THEME_ASSET_KINDS,
    THEME_FONT_SOURCES,
    THEME_FORMAT,
    THEME_RULE_KINDS,
    type Theme,
    type ThemeIssue,
    type ThemeRule,
} from "./types";

type Entry = { id?: unknown };

const COLOR_ROLES = new Set(["background", "foreground", "accent", "series"]);
const TEXT_ROLES = new Set(["text", "caption"]);
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/**
 * Every problem in `theme`, without throwing: the shape, duplicate ids, references to fonts, colours and text
 * styles it lacks, aliases that loop or lead nowhere, strings that are not colours, rule kinds this format does
 * not know (a warning: a tool skips them), and an `extends` chain deeper than one level. `base` is the theme
 * `theme.extends` names; references are checked against the two merged. {@link compileTheme} refuses a theme
 * with any error here.
 */
export function checkTheme(given: Theme, options: { base?: Theme } = {}): ThemeIssue[] {
    const issues: ThemeIssue[] = [];
    const theme = currentTheme(given);
    const error = (path: string, message: string) => issues.push({ severity: "error", path, message });
    const warn = (path: string, message: string) => issues.push({ severity: "warning", path, message });
    if (!isObject(theme)) return [{ severity: "error", path: "", message: "A theme is a JSON object." }];

    let sound = shapeIssues(theme, "", error, warn);
    const { base } = options;
    if (theme.extends !== undefined) {
        if (typeof theme.extends !== "string") error("extends", "`extends` is a theme id.");
        else if (!base) error("extends", `"${theme.id}" extends "${theme.extends}", which was not given to check it against.`);
        else if (base.id !== theme.extends) error("extends", `"${theme.id}" extends "${theme.extends}", but the base given is "${base.id}".`);
    } else if (base) {
        error("extends", `"${theme.id}" extends nothing, yet a base ("${base.id}") was given.`);
    }
    if (base) {
        if (!isObject(base)) return [...issues, { severity: "error", path: "extends", message: "The base theme is not a JSON object." }];
        if (base.extends !== undefined) error("extends", `"${base.id}" extends "${base.extends}" in turn: a theme extends one level only.`);
        sound = shapeIssues(base, "(base) ", error, warn) && sound;
    }
    if (!sound) return issues;

    const merged = base && base.extends === undefined && base.id === theme.extends ? mergeTheme(base, theme) : theme;
    referenceIssues(merged, error, warn);
    return issues;
}

type Report = (path: string, message: string) => void;

/**
 * What one theme file gets wrong on its own: missing or mistyped fields, duplicate and malformed ids. False when
 * it is too malformed to follow its references.
 */
function shapeIssues(theme: Theme, prefix: string, error: Report, warn: Report): boolean {
    let sound = true;
    const fatal = (path: string, message: string) => { sound = false; error(path, message); };
    const at = (path: string) => `${prefix}${path}`;
    if (theme.format !== THEME_FORMAT) fatal(at("format"), `The format is ${JSON.stringify(theme.format)}; this reads ${THEME_FORMAT}.`);
    if (typeof theme.id !== "string" || theme.id === "") error(at("id"), "A theme needs an `id`.");
    else if (!slugPattern.test(theme.id)) warn(at("id"), `"${theme.id}" is not a lowercase slug (such as "sea-blue").`);
    if (typeof theme.name !== "string" || theme.name === "") error(at("name"), "A theme needs a `name`.");
    if (theme.revision !== undefined && !(Number.isInteger(theme.revision) && theme.revision >= 0)) error(at("revision"), "`revision` is a whole number.");

    const list = (key: "colors" | "fonts" | "text" | "finishes" | "styles" | "plates" | "assets", required: boolean) => {
        const value = theme[key] as unknown;
        if (value === undefined) {
            if (required) fatal(at(key), `A theme needs \`${key}\`, a list.`);
            return;
        }
        if (!Array.isArray(value)) return fatal(at(key), `\`${key}\` is a list.`);
        const seen = new Set<string>();
        (value as Entry[]).forEach((entry, i) => {
            if (!isObject(entry) || typeof entry.id !== "string" || entry.id === "") return fatal(at(`${key}[${i}]`), "Each entry needs an `id`.");
            if (seen.has(entry.id)) error(at(`${key}[${i}].id`), `"${entry.id}" is in \`${key}\` twice.`);
            else if (!slugPattern.test(entry.id)) warn(at(`${key}[${i}].id`), `"${entry.id}" is not a lowercase slug (such as "sea-blue").`);
            seen.add(entry.id);
        });
    };
    list("colors", true);
    list("fonts", false);
    list("text", true);
    list("finishes", false);
    list("styles", false);
    list("plates", false);
    list("assets", false);
    for (const key of ["tags", "roles", "motion", "components"] as const) {
        if (theme[key] !== undefined && !isObject(theme[key])) fatal(at(key), `\`${key}\` is an object.`);
    }
    for (const key of ["rules", "avoid"] as const) {
        if (theme[key] !== undefined && !Array.isArray(theme[key])) fatal(at(key), `\`${key}\` is a list.`);
    }
    return sound;
}

/** What the merged theme names that it does not have. */
function referenceIssues(theme: Theme, error: Report, warn: Report): void {
    const colorIds = new Set(theme.colors.map((c) => c.id));
    const fontIds = new Set((theme.fonts ?? []).map((f) => f.id));
    const textIds = new Set(theme.text.map((t) => t.id));
    const finishIds = new Set((theme.finishes ?? []).map((f) => f.id));
    const styleIds = new Set((theme.styles ?? []).map((s) => s.id));
    const assetIds = new Set((theme.assets ?? []).map((a) => a.id));

    theme.colors.forEach((color, i) => {
        if (typeof color.name !== "string") error(`colors[${i}].name`, `"${color.id}" needs a \`name\`.`);
    });
    // resolveColors reports a value that is not a string too, at the same path.
    for (const issue of resolveColors(theme.colors).issues) error(issue.path, issue.message);

    (theme.fonts ?? []).forEach((font, i) => {
        if (typeof font.family !== "string" || font.family === "") error(`fonts[${i}].family`, `The font "${font.id}" needs a \`family\`.`);
        if (!Array.isArray(font.weights) || !font.weights.every(isNumber)) error(`fonts[${i}].weights`, "`weights` is a list of numbers, such as [400, 700].");
        if (!(THEME_FONT_SOURCES as readonly string[]).includes(font.source)) error(`fonts[${i}].source`, `\`source\` is one of ${THEME_FONT_SOURCES.join(", ")}.`);
        if (font.source === "file" && !font.file) error(`fonts[${i}].file`, `The font "${font.id}" comes from a file and names none.`);
    });

    theme.text.forEach((style, i) => {
        if (typeof style.name !== "string") error(`text[${i}].name`, `"${style.id}" needs a \`name\`.`);
        if (typeof style.font !== "string") error(`text[${i}].font`, `"${style.id}" needs a \`font\`: the id of one of \`fonts\`.`);
        else if (!fontIds.has(style.font)) error(`text[${i}].font`, `"${style.id}" is set in the font "${style.font}", which is not in \`fonts\`.`);
        if (style.color !== undefined && !colorIds.has(style.color)) error(`text[${i}].color`, `"${style.id}" is coloured "${style.color}", which is not in \`colors\`.`);
        const own = style as Record<string, unknown>;
        if ("fontFamily" in own) error(`text[${i}].fontFamily`, "A text style names its font by `font` (a font id), not `fontFamily`.");
        if ("fill" in own) error(`text[${i}].fill`, "A text style names its colour by `color` (a colour id), not `fill`.");
    });

    (theme.finishes ?? []).forEach((finish, i) => {
        if (typeof finish.source !== "string" || !/\bfn\s+finish\s*\(/.test(finish.source)) error(`finishes[${i}].source`, `The finish "${finish.id}" needs its WGSL \`source\`, defining \`fn finish(f: Finish) -> vec4f\`.`);
        for (const key of ["size", "strength", "light", "outline"] as const) if (finish[key] !== undefined && !isNumber(finish[key])) error(`finishes[${i}].${key}`, `\`${key}\` is a number.`);
        for (const key of ["ink", "paper"] as const) {
            const value = finish[key];
            if (typeof value === "string" && !colorIds.has(value) && !paintColor(value, {})) error(`finishes[${i}].${key}`, `"${value}" is neither in \`colors\` nor a colour.`);
        }
    });

    (theme.styles ?? []).forEach((style, i) => {
        if (typeof style.name !== "string") error(`styles[${i}].name`, `"${style.id}" needs a \`name\`.`);
        if (!isObject(style.props)) return error(`styles[${i}].props`, `The style "${style.id}" needs \`props\`: what a node naming it takes.`);
        if (style.types !== undefined && !isObject(style.types)) return error(`styles[${i}].types`, "`types` is an object of props by node type.");
        const bags: [string, unknown][] = [[`styles[${i}].props`, style.props], ...Object.entries(style.types ?? {}).map(([type, props]): [string, unknown] => [`styles[${i}].types.${type}`, props])];
        for (const [at, props] of bags) {
            if (!isObject(props)) { error(at, "Props are an object."); continue; }
            const finish = isObject(props.finish) ? props.finish.name : props.finish;
            if (typeof finish === "string" && !finishIds.has(finish)) error(`${at}.finish`, `"${finish}" is not in \`finishes\`.`);
            if (props.variant !== undefined) error(`${at}.variant`, "A style builds on no other style.");
        }
    });

    for (const [role, value] of Object.entries(theme.roles ?? {})) {
        const ids = Array.isArray(value) ? value : [value];
        const kind = COLOR_ROLES.has(role) ? "colors" : TEXT_ROLES.has(role) ? "text" : undefined;
        ids.forEach((id, i) => {
            const path = Array.isArray(value) ? `roles.${role}[${i}]` : `roles.${role}`;
            if (typeof id !== "string") return error(path, "A role names an id.");
            if (kind === "colors" && !colorIds.has(id)) error(path, `The role "${role}" names "${id}", which is not in \`colors\`.`);
            else if (kind === "text" && !textIds.has(id)) error(path, `The role "${role}" names "${id}", which is not in \`text\`.`);
            else if (!kind && ![colorIds, textIds, fontIds, assetIds].some((ids) => ids.has(id))) warn(path, `The role "${role}" names "${id}", which is no entry of this theme.`);
        });
    }
    if (theme.roles?.series) {
        const clashes = theme.roles.series.map((_, i) => `series-${i + 1}`).filter((id) => colorIds.has(id));
        if (clashes.length) error("roles.series", `\`roles.series\` writes ${clashes.join(", ")}, which \`colors\` already has.`);
    }

    (theme.assets ?? []).forEach((asset, i) => {
        if (!(THEME_ASSET_KINDS as readonly string[]).includes(asset.kind)) error(`assets[${i}].kind`, `\`kind\` is one of ${THEME_ASSET_KINDS.join(", ")}.`);
        if (typeof asset.src !== "string" || asset.src === "") error(`assets[${i}].src`, `The asset "${asset.id}" needs a \`src\`.`);
    });

    for (const [type, style] of Object.entries(theme.components ?? {})) {
        if (type.trim() === "") error("components", "A component type is a non-empty key, such as \"charts.bar\".");
        if (typeof style !== "string" || style.trim() === "") error(`components.${type}`, `The default style for "${type}" is a saved style's id, a non-empty string.`);
        else if (!styleIds.has(style) && !slugPattern.test(style)) warn(`components.${type}`, `"${style}" is not a lowercase slug (such as "minimal-bars").`);
    }

    (theme.rules ?? []).forEach((rule, i) => ruleIssues(rule, `rules[${i}]`, { colorIds, textIds }, error, warn));
}

function ruleIssues(rule: ThemeRule, path: string, ids: { colorIds: Set<string>; textIds: Set<string> }, error: Report, warn: Report): void {
    if (!isObject(rule) || !(THEME_RULE_KINDS as readonly string[]).includes(rule.kind)) {
        warn(path, `${JSON.stringify((rule as { kind?: unknown })?.kind)} is not a rule kind this format knows (${THEME_RULE_KINDS.join(", ")}); it is skipped.`);
        return;
    }
    const color = (field: string, id: unknown) => {
        if (typeof id !== "string") error(`${path}.${field}`, "Name a colour id.");
        else if (!ids.colorIds.has(id)) error(`${path}.${field}`, `"${id}" is not in \`colors\`.`);
    };
    const text = (field: string, id: unknown) => {
        if (typeof id !== "string") error(`${path}.${field}`, "Name a text style id.");
        else if (!ids.textIds.has(id)) error(`${path}.${field}`, `"${id}" is not in \`text\`.`);
    };
    const number = (field: string, value: unknown, optional = false) => {
        if (optional && value === undefined) return;
        if (!isNumber(value) || value < 0) error(`${path}.${field}`, `\`${field}\` is a number, 0 or more.`);
    };
    switch (rule.kind) {
        case "maxPerFrame": color("color", rule.color); number("max", rule.max); break;
        case "onlyFonts": break;
        case "noRawColors": number("tolerance", rule.tolerance, true); break;
        case "contrast":
            if (!Array.isArray(rule.text)) error(`${path}.text`, "`text` is a list of text style ids.");
            else rule.text.forEach((id, i) => text(`text[${i}]`, id));
            number("min", rule.min);
            break;
        case "safeArea": number("inset", rule.inset); break;
        case "namedStyles": break;
        case "textLength": text("style", rule.style); number("maxWords", rule.maxWords); break;
    }
}

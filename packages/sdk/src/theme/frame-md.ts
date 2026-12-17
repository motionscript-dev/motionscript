import { compileTheme } from "./compile";
import { flatten, hexOf, TEXT_FIELDS } from "./convert";
import { describeRule } from "./describe";
import { googleFontsUrl } from "./sheet";
import type { Theme } from "./types";

const yaml = (value: unknown) => JSON.stringify(value);
const cell = (value: unknown) => (value === undefined || value === "" ? "" : String(value).replace(/\|/g, "\\|").replace(/\n/g, " "));

/**
 * `theme` (merged with the `base` it extends) as a HyperFrames-style `frame.md`: a DESIGN.md-like file whose YAML
 * front matter is the normative part (name, modes, colours as hex per mode, the type scale with families and
 * colours resolved, fonts, motion) and whose Markdown body is context for an agent (the guide, a colour table per
 * mode with usage notes, the type scale, motion, assets, what to avoid and the rules). Front matter values are
 * JSON, which YAML reads.
 */
export function toFrameMd(theme: Theme, options: { base?: Theme } = {}): string {
    const merged = flatten(theme, options.base);
    const modes = merged.modes?.length ? merged.modes : [undefined];
    const compiled = modes.map((mode) => ({ mode, colors: compileTheme(theme, { base: options.base, ...(mode && { mode: mode.id }) }).colors as Record<string, string> }));
    const first = compiled[0].colors;
    const hex = (colors: Record<string, string>, id: string) => hexOf(colors[id] ?? id) ?? colors[id];
    const fonts = merged.fonts ?? [];
    const familyOf = new Map(fonts.map((f) => [f.id, f.family]));

    const front: string[] = ["---", `name: ${yaml(merged.name)}`, `id: ${yaml(merged.id)}`];
    if (merged.description) front.push(`description: ${yaml(merged.description)}`);
    if (merged.modes?.length) front.push(`modes: ${yaml(merged.modes.map((m) => m.id))}`);
    const colorBlock = (colors: Record<string, string>, indent: string) => merged.colors.map((c) => `${indent}${c.id}: ${yaml(hex(colors, c.id))}`);
    if (merged.modes?.length) {
        front.push("colors:");
        for (const { mode, colors } of compiled) front.push(`  ${mode!.id}:`, ...colorBlock(colors, "    "));
    } else {
        front.push("colors:", ...colorBlock(first, "  "));
    }
    front.push("typography:");
    for (const t of merged.text) {
        front.push(`  ${t.id}:`, `    fontFamily: ${yaml(familyOf.get(t.font) ?? t.font)}`);
        for (const key of TEXT_FIELDS) if (t[key] !== undefined) front.push(`    ${key}: ${yaml(t[key])}`);
        if (t.color) front.push(`    color: ${yaml(t.color)}`);
    }
    if (fonts.length) {
        front.push("fonts:");
        for (const f of fonts) front.push(`  ${f.id}: ${yaml({ family: f.family, weights: f.weights, source: f.source, ...(f.italics && { italics: true }), ...(f.fallback && { fallback: f.fallback }) })}`);
    }
    if (merged.roles) front.push(`roles: ${yaml(merged.roles)}`);
    if (merged.motion) front.push(`motion: ${yaml(merged.motion)}`);
    front.push("---", "");

    const body: string[] = [`# ${merged.name}`, ""];
    if (merged.description) body.push(merged.description, "");
    if (merged.guide) body.push("## Intent", "", merged.guide.trim(), "");
    body.push("## Color Palette", "");
    for (const { mode, colors } of compiled) {
        if (mode) body.push(`### ${mode.name} Mode`, "");
        body.push("| Token | Value | Usage |", "| --- | --- | --- |");
        for (const c of merged.colors) body.push(`| \`${c.id}\` | ${cell(hex(colors, c.id))} | ${cell(c.usage)} |`);
        body.push("");
    }
    body.push("## Typography", "");
    if (fonts.length) {
        body.push("### Font Families", "");
        for (const f of fonts) body.push(`- **${f.family}** (\`${f.id}\`): ${f.weights.join(", ")}${f.italics ? ", italics" : ""}${f.fallback ? `; fallback ${f.fallback}` : ""}${f.usage ? `. ${f.usage}` : ""}`);
        body.push("");
        const url = googleFontsUrl(fonts);
        if (url) body.push("### Google Fonts Import", "", "```html", `<link rel="stylesheet" href="${url}">`, "```", "");
    }
    body.push("### Type Scale", "", "| Style | Family | Size | Weight | Line height | Tracking | Colour | Usage |", "| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const t of merged.text) {
        body.push(`| \`${t.id}\` | ${cell(familyOf.get(t.font) ?? t.font)} | ${cell(t.fontSize)} | ${cell(t.fontWeight)} | ${cell(t.lineHeight)} | ${cell(t.letterSpacing)} | ${t.color ? `\`${t.color}\`` : ""} | ${cell(t.usage)} |`);
    }
    body.push("");
    if (merged.motion) {
        const { entrance, stagger, eases, overshoot } = merged.motion;
        body.push("## Animation Guidelines", "");
        if (entrance) body.push(`- Entrance: ${entrance.kind} over ${entrance.seconds} s.`);
        if (stagger !== undefined) body.push(`- Stagger: ${stagger} s between siblings.`);
        for (const [name, ease] of Object.entries(eases ?? {})) body.push(`- ${name} ease: \`${JSON.stringify(ease)}\``);
        if (overshoot !== undefined) body.push(`- Overshoot: ${overshoot}.`);
        body.push("");
    }
    if (merged.assets?.length) {
        body.push("## Assets", "");
        for (const a of merged.assets) body.push(`- \`${a.id}\` (${a.kind}): ${a.src}${a.usage ? `. ${a.usage}` : ""}`);
        body.push("");
    }
    if (merged.avoid?.length) body.push("## Avoid", "", ...merged.avoid.map((a) => `- ${a}`), "");
    const rules = (merged.rules ?? []).map(describeRule).filter((r): r is string => r !== undefined);
    if (rules.length) body.push("## Rules", "", ...rules.map((r) => `- ${r}`), "");
    return `${[...front, ...body].join("\n").trimEnd()}\n`;
}

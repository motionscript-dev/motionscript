import { compileTheme } from "./compile";
import { aliasTarget, flatten, hexOf, valueIn } from "./convert";
import { describeRule } from "./describe";
import { contrastRatio } from "./paint";
import type { Theme, ThemeFont } from "./types";
import { colorOps } from "@motionscript/core/sdk";

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ENTITIES[c]);

/** The Google Fonts stylesheet URL for `fonts` that come from Google; `undefined` when none do. */
export function googleFontsUrl(fonts: readonly ThemeFont[]): string | undefined {
    const google = fonts.filter((f) => f.source === "google");
    if (google.length === 0) return undefined;
    const families = google.map((f) => {
        const weights = [...new Set(f.weights.length ? f.weights : [400])].sort((a, b) => a - b);
        const axis = f.italics
            ? `ital,wght@${[...weights.map((w) => `0,${w}`), ...weights.map((w) => `1,${w}`)].join(";")}`
            : `wght@${weights.join(";")}`;
        return `family=${encodeURIComponent(f.family).replace(/%20/g, "+")}:${axis}`;
    });
    return `https://fonts.googleapis.com/css2?${families.join("&")}&display=swap`;
}

/** A small Markdown subset (headings, lists, paragraphs, `code`, **bold**, *italic*) as HTML, for a guide. */
function markdown(text: string): string {
    const inline = (s: string) => escape(s)
        .replace(/`([^`]+)`/g, "<code>$1</code>")
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/\*([^*]+)\*/g, "<em>$1</em>");
    const out: string[] = [];
    let list = false;
    let para: string[] = [];
    const flush = () => {
        if (para.length) out.push(`<p>${inline(para.join(" "))}</p>`);
        para = [];
    };
    for (const line of text.split(/\r?\n/)) {
        const heading = /^(#{1,6})\s+(.*)$/.exec(line);
        const item = /^\s*[-*]\s+(.*)$/.exec(line);
        if (!item && list) { out.push("</ul>"); list = false; }
        if (heading) { flush(); const level = Math.min(6, heading[1].length + 1); out.push(`<h${level}>${inline(heading[2])}</h${level}>`); }
        else if (item) { flush(); if (!list) { out.push("<ul>"); list = true; } out.push(`<li>${inline(item[1])}</li>`); }
        else if (line.trim() === "") flush();
        else para.push(line.trim());
    }
    flush();
    if (list) out.push("</ul>");
    return out.join("\n");
}

/**
 * A printable one-page sheet of `theme` (merged with the `base` it extends) in `mode` (its first by default), as one
 * self-contained HTML document: colour swatches with their names, values and usage, each text style set in its own
 * font (Google Fonts linked for fonts from Google) on the theme's ground, fonts, roles, motion, assets, what to
 * avoid, the rules and the guide. It reads nothing and loads only those font stylesheets.
 */
export function themeSheet(theme: Theme, options: { mode?: string; base?: Theme } = {}): string {
    const merged = flatten(theme, options.base);
    const modes = merged.modes ?? [];
    const mode = options.mode ?? modes[0]?.id;
    const colors = compileTheme(theme, { base: options.base, ...(mode !== undefined && { mode }) }).colors as Record<string, string>;
    const hex = (id: string | undefined) => (id === undefined ? undefined : hexOf(colors[id] ?? id));
    const ground = hex(merged.roles?.background) ?? "#ffffff";
    const fonts = merged.fonts ?? [];
    const familyOf = new Map(fonts.map((f) => [f.id, f]));
    const stack = (font: ThemeFont | undefined) => [...(font ? [font.family, font.fallback].filter(Boolean).map((f) => `'${String(f).replace(/'/g, "")}'`) : []), "sans-serif"].join(", ");
    const url = googleFontsUrl(fonts);
    const first = modes[0]?.id;
    const readable = (bg: string) => {
        const c = colorOps.literal(bg);
        return c && contrastRatio(c, [1, 1, 1, 1]) > contrastRatio(c, [0, 0, 0, 1]) ? "#ffffff" : "#111111";
    };

    const swatches = merged.colors.map((c) => {
        const value = hex(c.id) ?? colors[c.id];
        const raw = valueIn(c.value, mode, first);
        const alias = raw === undefined ? undefined : aliasTarget(raw);
        return `<figure class="swatch"><div class="chip" style="background:${escape(value)};color:${readable(value)}">${escape(value)}</div>
<figcaption><b>${escape(c.name)}</b> <code>${escape(c.id)}</code>${alias ? ` <span class="muted">→ ${escape(alias)}</span>` : ""}${c.group ? ` <span class="muted">· ${escape(c.group)}</span>` : ""}${c.usage ? `<br>${escape(c.usage)}` : ""}</figcaption></figure>`;
    }).join("\n");

    const specimens = merged.text.map((t) => {
        const font = familyOf.get(t.font);
        const size = typeof t.fontSize === "number" ? t.fontSize : 48;
        const shown = Math.min(size, 64);
        const style = [
            `font-family:${stack(font)}`,
            `font-size:${shown}px`,
            t.fontWeight !== undefined && `font-weight:${t.fontWeight}`,
            t.fontStyle && `font-style:${t.fontStyle}`,
            t.lineHeight !== undefined && `line-height:${t.lineHeight}`,
            t.letterSpacing !== undefined && `letter-spacing:${(t.letterSpacing * shown) / size}px`,
            `color:${hex(t.color) ?? hex(merged.roles?.foreground) ?? readable(ground)}`,
        ].filter(Boolean).join(";");
        const facts = [font?.family ?? t.font, `${t.fontSize ?? "—"}${typeof t.fontSize === "number" ? " px" : ""}`, t.fontWeight, t.lineHeight !== undefined && `line ${t.lineHeight}`, t.letterSpacing !== undefined && `tracking ${t.letterSpacing}`, t.color && `colour ${t.color}`].filter(Boolean).join(" · ");
        return `<div class="specimen"><div class="sample" style="${escape(style)}">${escape(t.name)}</div>
<div class="meta"><code>${escape(t.id)}</code> ${escape(facts)}${shown < size ? ` <span class="muted">(shown at ${shown} px)</span>` : ""}${t.usage ? `<br>${escape(t.usage)}` : ""}</div></div>`;
    }).join("\n");

    const rows = (items: Array<[string, string]>) => `<dl>${items.map(([k, v]) => `<dt>${escape(k)}</dt><dd>${v}</dd>`).join("")}</dl>`;
    const sections: string[] = [];
    if (fonts.length) sections.push(`<h2>Fonts</h2>${rows(fonts.map((f) => [f.id, `<span style="font-family:${escape(stack(f))}">${escape(f.family)}</span> · ${escape(f.weights.join(", "))}${f.italics ? " · italics" : ""} · ${escape(f.source)}${f.fallback ? ` · fallback ${escape(f.fallback)}` : ""}${f.usage ? `<br><span class="muted">${escape(f.usage)}</span>` : ""}`]))}`);
    const roles = Object.entries(merged.roles ?? {}).filter(([, v]) => v !== undefined);
    if (roles.length) sections.push(`<h2>Roles</h2>${rows(roles.map(([role, v]) => [role, (Array.isArray(v) ? v : [v]).map((id) => `<code>${escape(id)}</code>`).join(", ")]))}`);
    const motion = merged.motion;
    if (motion) {
        const items: Array<[string, string]> = [];
        if (motion.entrance) items.push(["entrance", `${escape(motion.entrance.kind)} over ${escape(motion.entrance.seconds)} s`]);
        if (motion.stagger !== undefined) items.push(["stagger", `${escape(motion.stagger)} s`]);
        for (const [name, ease] of Object.entries(motion.eases ?? {})) items.push([`${name} ease`, `<code>${escape(JSON.stringify(ease))}</code>`]);
        if (motion.overshoot !== undefined) items.push(["overshoot", escape(motion.overshoot)]);
        sections.push(`<h2>Motion</h2>${rows(items)}`);
    }
    if (merged.assets?.length) sections.push(`<h2>Assets</h2>${rows(merged.assets.map((a) => [a.id, `${escape(a.name)} (${escape(a.kind)}) <code>${escape((mode && a.variants?.[mode]) ?? a.src)}</code>${a.usage ? `<br><span class="muted">${escape(a.usage)}</span>` : ""}`]))}`);
    if (merged.components && Object.keys(merged.components).length) sections.push(`<h2>Default styles</h2>${rows(Object.entries(merged.components).map(([type, style]) => [type, `<code>${escape(style)}</code>`]))}`);
    if (merged.avoid?.length) sections.push(`<h2>Avoid</h2><ul>${merged.avoid.map((a) => `<li>${escape(a)}</li>`).join("")}</ul>`);
    const rules = (merged.rules ?? []).map(describeRule).filter((r): r is string => r !== undefined);
    if (rules.length) sections.push(`<h2>Rules</h2><ul>${rules.map((r) => `<li>${markdown(r).replace(/^<p>|<\/p>$/g, "")}</li>`).join("")}</ul>`);
    if (merged.guide) sections.push(`<h2>Guide</h2><div class="guide">${markdown(merged.guide)}</div>`);

    const modeName = modes.find((m) => m.id === mode)?.name;
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(merged.name)} theme</title>
${url ? `<link rel="preconnect" href="https://fonts.googleapis.com">\n<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n<link rel="stylesheet" href="${escape(url)}">` : ""}
<style>
@page { size: A4; margin: 12mm; }
* { box-sizing: border-box; }
body { margin: 0; padding: 32px; font: 13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1b1b1b; background: #fff; }
header { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; border-bottom: 1px solid #ddd; padding-bottom: 12px; }
h1 { margin: 0; font-size: 26px; }
h2 { font-size: 15px; margin: 22px 0 8px; text-transform: uppercase; letter-spacing: .06em; color: #555; }
code { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; background: #f2f2f2; padding: 0 3px; border-radius: 3px; }
.muted { color: #777; }
.swatches { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px; }
.swatch { margin: 0; break-inside: avoid; }
.chip { height: 64px; border-radius: 6px; border: 1px solid rgba(0,0,0,.12); display: flex; align-items: flex-end; padding: 6px 8px; font: 11px ui-monospace, Menlo, monospace; }
figcaption { margin-top: 6px; font-size: 12px; }
.ground { background: ${escape(ground)}; border-radius: 8px; padding: 20px 24px; border: 1px solid rgba(0,0,0,.12); }
.specimen { padding: 10px 0; border-bottom: 1px solid rgba(127,127,127,.25); break-inside: avoid; }
.specimen:last-child { border-bottom: 0; }
.sample { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.meta { margin-top: 4px; font-size: 12px; color: ${readable(ground) === "#ffffff" ? "#d6d6d6" : "#555"}; }
.meta code { background: rgba(127,127,127,.2); color: inherit; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 0; }
dt { font-weight: 600; }
dd { margin: 0; }
.columns { columns: 2 280px; column-gap: 32px; }
.columns > section { break-inside: avoid; }
.guide h3, .guide h4 { font-size: 14px; margin: 12px 0 4px; }
</style>
</head>
<body>
<header><div><h1>${escape(merged.name)}</h1>${merged.description ? `<div>${escape(merged.description)}</div>` : ""}</div>
<div class="muted"><code>${escape(merged.id)}</code>${merged.revision !== undefined ? ` · revision ${escape(merged.revision)}` : ""}${modeName ? ` · ${escape(modeName)} mode` : ""}${modes.length > 1 ? ` (of ${escape(modes.map((m) => m.name).join(", "))})` : ""}</div></header>
<h2>Colours</h2>
<div class="swatches">
${swatches}
</div>
<h2>Text styles</h2>
<div class="ground">
${specimens}
</div>
<div class="columns">
${sections.map((s) => `<section>${s}</section>`).join("\n")}
</div>
</body>
</html>
`;
}

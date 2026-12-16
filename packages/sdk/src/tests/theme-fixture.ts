import type { Theme } from "../theme";

/** The spec's own example, less `extends` and the parts that only tools read. */
export const MOTIONSCRIPT: Theme = {
    format: 1,
    id: "motionscript",
    name: "Motionscript",
    revision: 7,
    description: "Calm neutral greys, one coral dot that carries the film.",
    tags: { mood: ["confident", "calm"], energy: "punchy", use: ["promo", "product"] },
    modes: [{ id: "light", name: "Light" }, { id: "dark", name: "Dark" }],
    colors: [
        { id: "coral-500", name: "Coral", group: "Base", value: "#E96767", usage: "The logo's dot. Never a background." },
        { id: "blue-500", name: "Blue", group: "Base", value: { light: "#4673CF", dark: "#5B84D6" } },
        { id: "paper", name: "Paper", value: { light: "#FBFBFB", dark: "#1B1B1B" } },
        { id: "ink", name: "Ink", value: { light: "#202020", dark: "#EDEDED" } },
        { id: "muted", name: "Muted", value: { light: "#6B6B6B", dark: "#A8A8A8" } },
        { id: "accent", name: "Accent", value: "{coral-500}" },
        { id: "primary", name: "Primary", value: "{blue-500}" },
    ],
    fonts: [
        { id: "display", family: "DM Serif Display", weights: [400], source: "google", fallback: "Georgia" },
        { id: "sans", family: "DM Sans", weights: [400, 500, 700], italics: true, source: "google" },
    ],
    text: [
        { id: "title", name: "Title", font: "display", fontSize: 140, fontWeight: 400, letterSpacing: -2, lineHeight: 1.05, color: "ink", usage: "Five words or fewer." },
        { id: "body", name: "Body", font: "sans", fontSize: 48, lineHeight: 1.35, color: "ink" },
        { id: "label", name: "Label", font: "sans", fontSize: 24, fontWeight: 500, color: "muted" },
    ],
    roles: { background: "paper", foreground: "ink", text: "body", accent: "accent", series: ["primary", "blue-500", "muted"] },
    motion: { entrance: { kind: "pop", seconds: 0.4 }, stagger: 0.07, eases: { enter: { kind: "out", args: { type: "back", overshoot: 1.7 } } } },
    assets: [{ id: "logo", name: "Logo", kind: "image", src: "assets/mark.svg", variants: { light: "assets/mark-dark.svg" } }],
    rules: [
        { kind: "maxPerFrame", color: "accent", max: 1 },
        { kind: "onlyFonts" },
        { kind: "noRawColors" },
        { kind: "contrast", text: ["body", "label"], min: 4.5 },
        { kind: "safeArea", inset: 0.05 },
        { kind: "textLength", style: "title", maxWords: 5 },
    ],
    avoid: ["gradients on type"],
    guide: "## Intent\nQuiet frames, one thing at a time.",
    components: { "charts.bar": "minimal-bars" },
};

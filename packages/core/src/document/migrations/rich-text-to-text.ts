import type { DocumentMigration, JsonDocument, NoteChange } from "../migrate";

const SPAN_STYLE = ["fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "fill", "stroke"] as const;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** A span tree as Text's string and runs: each text-bearing span one run, carrying what it and its ancestors set. */
export function spansToRuns(spans: unknown): { text: string; runs: Json[] } {
    let text = "";
    const runs: Json[] = [];
    const walk = (span: unknown, inherited: Json): void => {
        if (!isObject(span)) return;
        const style = { ...inherited };
        for (const key of SPAN_STYLE) if (span[key] != null) style[key] = span[key];
        if (typeof span.text === "string" && span.text !== "") {
            const start = text.length;
            text += span.text;
            if (Object.keys(style).length > 0) runs.push({ start, end: text.length, ...style });
        }
        if (Array.isArray(span.children)) for (const child of span.children) walk(child, style);
    };
    for (const span of Array.isArray(spans) ? spans : [spans]) walk(span, {});
    return { text, runs };
}

function richToText(row: Json, path: string, note: NoteChange): Json {
    const { spans, ...props } = isObject(row.props) ? row.props : ({} as Json);
    const { text, runs } = spansToRuns(spans);
    note(`${path}.type`, `richtext is now a text: its spans became \`text\` and \`runs\`.`);
    return { ...row, type: "text", props: { ...props, text, ...(runs.length > 0 && { runs }) } };
}

/** Format 1 to 2: the `richtext` node type is gone, its rows become `text` rows with `runs`. */
export const richTextToText: DocumentMigration = {
    from: 1,
    description: "richtext rows become text rows with runs",
    clip(clip: JsonDocument, note: NoteChange): JsonDocument {
        if (!Array.isArray(clip.nodes)) return clip;
        const rich = new Set<unknown>();
        const nodes = clip.nodes.map((row: unknown, i: number) => {
            if (!isObject(row) || row.type !== "richtext") return row;
            rich.add(row.id);
            return richToText(row, `nodes[${i}]`, note);
        });
        if (rich.size === 0) return clip;
        // `spans` is no prop of a text: a command that set it sets the runs nothing can tween, so it is dropped.
        const commands = Array.isArray(clip.commands)
            ? clip.commands.map((command: unknown, i: number) => {
                if (!isObject(command) || !rich.has(command.targetId) || !isObject(command.args) || !("spans" in command.args)) return command;
                const { spans: _spans, ...args } = command.args;
                note(`commands[${i}].args.spans`, "dropped: a text's runs are not animated.");
                return { ...command, args };
            })
            : clip.commands;
        return { ...clip, nodes, ...(commands !== undefined && { commands }) };
    },
};

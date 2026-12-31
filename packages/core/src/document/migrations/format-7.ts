import type { DocumentMigration, JsonDocument, NoteChange } from "../migrate";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const isBlur = (v: unknown): v is Json => isObject(v) && v.type === "motionBlur";

const PHASES: Readonly<Record<string, number>> = { behind: -1, centered: 0, ahead: 1 };
const BEHIND_FROM = 1 / 3;

/** A `motionBlur` effect as the attribute: its length was percent of a frame's movement, times its strength. */
function blurOf({ length = 50, strength = 1, axis = "both", alignment = "centered" }: Json): unknown {
    const amount = Math.max(0, Math.min(720, Math.round(Number(length) * 36 * Number(strength)) / 10)) || 0;
    const { x = 1, y = 1 } = (isObject(axis) ? axis : { x: axis === "y" ? 0 : 1, y: axis === "x" ? 0 : 1 }) as { x?: number; y?: number };
    const phase = typeof alignment === "number" ? alignment : PHASES[String(alignment)] ?? 0;
    const sits = phase < -BEHIND_FROM ? "behind" : phase > BEHIND_FROM ? "ahead" : undefined;
    if (x === 1 && y === 1 && !sits) return amount;
    return { amount, ...(x !== 1 && { x }), ...(y !== 1 && { y }), ...(sits && { alignment: sits }) };
}

/** `props`, or a command's arguments. `blurs` for a node one of whose lists has a motion blur: a list without one is then none. */
function current(props: unknown, blurs: boolean): unknown {
    if (!isObject(props)) return props;
    let out = props;
    if (Array.isArray(out.effects) && blurs) {
        const { effects, ...rest } = out as Json & { effects: unknown[] };
        const kept = effects.filter((effect) => !isBlur(effect)), blur = effects.find((effect) => isBlur(effect) && effect.mode !== "backdrop") as Json | undefined;
        out = { ...rest, effects: kept, motionBlur: blur ? blurOf(blur) : 0 };
    }
    if ("shutter" in out) {
        const { shutter, ...rest } = out;
        out = { ...rest, motionBlur: shutter };
    }
    return out;
}

/** Format 6 to 7: the `motionBlur` effect and a 3D viewport's `shutter` are the `motionBlur` attribute that everything has. */
export const format7: DocumentMigration = {
    from: 6,
    description: "a motion blur is an attribute, in degrees, instead of an effect or a viewport's shutter",
    clip(clip: JsonDocument, note: NoteChange): JsonDocument {
        const rows = Array.isArray(clip.nodes) ? clip.nodes as unknown[] : [], commands = Array.isArray(clip.commands) ? clip.commands as unknown[] : [];
        const blurs = new Set<unknown>(), viewports = new Set<unknown>();
        const look = (id: unknown, props: unknown) => { if (isObject(props) && Array.isArray(props.effects) && props.effects.some(isBlur)) blurs.add(id); };
        for (const row of rows) {
            if (!isObject(row)) continue;
            look(row.id, row.props);
            if (row.type === "canvas3d") viewports.add(row.id);
        }
        for (const command of commands) if (isObject(command)) look(command.targetId, command.args);
        const say = "Motion blur is now the `motionBlur` attribute, in degrees: 180 is a film camera's, 360 a whole frame's movement.";
        const change = <K extends "props" | "args">(item: unknown, key: K, id: unknown, path: string): unknown => {
            if (!isObject(item)) return item;
            const props = item[key];
            if (!isObject(props) || !((blurs.has(id) && Array.isArray(props.effects)) || (viewports.has(id) && "shutter" in props))) return item;
            note(path, say);
            return { ...item, [key]: current(props, blurs.has(id)) };
        };
        const nodes = rows.map((row, i) => change(row, "props", isObject(row) && row.id, `nodes[${i}]`));
        const steps = commands.map((command, i) => change(command, "args", isObject(command) && command.targetId, `commands[${i}]`));
        if (nodes.every((row, i) => row === rows[i]) && steps.every((step, i) => step === commands[i])) return clip;
        return { ...clip, nodes, ...(commands.length > 0 && { commands: steps }) };
    },
};

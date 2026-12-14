import type { DocumentMigration, JsonDocument, NoteChange } from "../migrate";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** Format 2 to 3: the `flash` command is gone, so a document's `flash` commands are dropped. */
export const flashRemoved: DocumentMigration = {
    from: 2,
    description: "flash commands are dropped",
    clip(clip: JsonDocument, note: NoteChange): JsonDocument {
        if (!Array.isArray(clip.commands)) return clip;
        const commands = clip.commands.filter((command: unknown, i: number) => {
            if (!isObject(command) || command.type !== "flash") return true;
            note(`commands[${i}]`, "dropped: the flash command is gone.");
            return false;
        });
        return commands.length === clip.commands.length ? clip : { ...clip, commands };
    },
};

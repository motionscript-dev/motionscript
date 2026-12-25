import type { DocumentMigration, JsonDocument, NoteChange } from "../migrate";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

const lights = (props: unknown) => isObject(props) && Array.isArray(props.lights) && props.lights.length > 0;
const exposes = (props: unknown) => isObject(props) && typeof props.exposure === "number";

const MESSAGE = "The strengths of 3D lights have a new scale since this was written: `intensity` 1 is a well lit subject now (a key of 1 with a fill of 0.3), and an `exposure` counts stops, 0 as it is and 1 twice as bright. "
    + "They are drawn as written, so it may look far too bright. Set them again, then write `\"formatVersion\": 4` at the top of the document, which ends this message.";

/** Format 3 to 4: what a 3D light's strength and an exposure mean has changed. Nothing is rewritten, since how a scene was lit is its author's; a document that says either is told, once. */
export const lightScale: DocumentMigration = {
    from: 3,
    description: "documents that light a 3D stage are told that strengths have a new scale",
    clip(clip: JsonDocument, note: NoteChange): JsonDocument {
        const nodes = Array.isArray(clip.nodes) ? clip.nodes : [], commands = Array.isArray(clip.commands) ? clip.commands : [];
        const node = nodes.findIndex((n: unknown) => isObject(n) && (lights(n.props) || (n.type === "canvas3d" && exposes(n.props))));
        if (node >= 0) note(`nodes[${node}]`, MESSAGE, (nodes[node] as { id?: string }).id);
        else {
            const command = commands.findIndex((c: unknown) => isObject(c) && (c.type === "lightTo" || c.type === "exposureTo" || lights(c.args)));
            if (command >= 0) note(`commands[${command}]`, MESSAGE, (commands[command] as { targetId?: string }).targetId);
        }
        return clip;
    },
};

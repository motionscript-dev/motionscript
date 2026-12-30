import type { NodeStyle } from "@/project/config";
import { DOCUMENT_MIGRATIONS, type JsonDocument } from "./migrate";

type Props = NodeStyle["props"];

// What a style says of every type may be a mesh's, and a mesh's steps leave the others' props alone.
const SHARED = "mesh3d";

function currentProps(type: string, props: Props): Props {
    const clip: JsonDocument = { nodes: [{ id: "style", type, props }] };
    const now = DOCUMENT_MIGRATIONS.reduce((at, step) => step.clip?.(at, () => {}) ?? at, clip);
    return now === clip ? props : (now.nodes as { props: Props }[])[0].props;
}

/** A theme's style as this version reads it: a theme has no format number that says who wrote it. The same object where nothing was old. */
export function currentNodeStyle<T extends NodeStyle>(style: T): T {
    const props = currentProps(SHARED, style.props);
    const types = style.types && Object.fromEntries(Object.entries(style.types).map(([type, own]) => [type, currentProps(type, own)]));
    const same = props === style.props && (!types || Object.keys(types).every((type) => types[type] === style.types![type]));
    return same ? style : { ...style, props, ...(types && { types }) };
}

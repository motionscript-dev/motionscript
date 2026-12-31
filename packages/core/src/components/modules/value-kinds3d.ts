import { STAGE_ENVIRONMENT_DEFAULTS } from "@/components/modules/environment3d";
import { STAGE_FOG_DEFAULTS } from "@/components/modules/fog3d";
import { STAGE_POST_DEFAULTS } from "@/components/modules/post3d";
import { ENTRY_FITS, INDIRECT_FITS, PANEL_FITS, STAGE_ENVIRONMENT_FIELDS, STAGE_FIELD_FITS, STAGE_FOG_FIELDS, STAGE_POST_FIELDS } from "@/components/modules/stage-kinds3d";
import type { Fits3D } from "@/render3d/fits3d";
import { FIELDS as LIGHTING_FIELDS } from "@/render3d/lighting";
import { LIGHT_DEFAULTS, LIGHT_TYPES, lightFields3D, lightFits3D } from "@/render3d/light";
import { MASK_FIELDS } from "@/render3d/masks";
import { LAYER_WORDS } from "@/render3d/material-layers";
import { BASIC_FIELDS, COMMON_FIELDS, MATERIAL_GROUPS, OF_KIND, OWN_FIELDS, type MaterialField } from "@/render3d/material-table";
import { TONE_TYPES } from "@/render3d/tone";

/** How a value of one of 3D's own kinds is written in a document, read off the tables that check it. */
export interface ValueKind3D {
    /** It is a list of these. */
    readonly list?: true;
    /** What it may be besides an object, or all there is to say. */
    readonly says?: string;
    /** By the `type` it has, what goes with it. */
    readonly types?: Readonly<Record<string, readonly string[]>>;
    /** What every type takes beside its own; all it takes, where it has no `type`. */
    readonly every?: readonly string[];
    /** What each is, by its name. */
    readonly fields?: Readonly<Record<string, string>>;
    /** By `type`, what it is until told otherwise; under `""` for every type. */
    readonly defaults?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

const saysOf = (fits: Fits3D) => Object.fromEntries(Object.entries(fits).map(([key, fit]) => [key, fit.says]));

/** What a script takes that an author writes; `language` and `contract` have their one value by themselves. */
const SCRIPT = ["source", "uniforms", "textures", "buffers"];
const HOST_ONLY: ReadonlySet<string> = new Set(["language", "contract", "shaderId"]);
const script = (functions: string) => ({
    source: `the WGSL itself, a text with ${functions}`,
    uniforms: "what its `struct Params` declares, by name: numbers, true or false, lists of numbers",
    textures: "pictures by name, each read with `sample_<name>(uv)`",
    buffers: "a GPU program's buffers by name",
});

const written = (types: Readonly<Record<string, readonly string[]>>) =>
    Object.fromEntries(Object.entries(types).map(([type, fields]) => [type, fields.filter((key) => !HOST_ONLY.has(key))]));
const untyped = (defaults: Readonly<Record<string, object>>) =>
    Object.fromEntries(Object.entries(defaults).map(([type, { type: _type, ...own }]: [string, { type?: unknown }]) => [type, own]));

const shown = (field: MaterialField): string => {
    const { default: unset } = field as { default?: unknown };
    if (field.kind === "enum") return ` = ${[unset, ...field.options.filter((o) => o !== unset)].filter((o) => o !== undefined).map((o) => JSON.stringify(o)).join(" | ")}`;
    return unset === undefined ? "" : ` = ${JSON.stringify(unset)}`;
};
const group = (fields: Readonly<Record<string, MaterialField>>) => `{ ${Object.entries(fields).map(([key, field]) => `${key}${shown(field)}`).join(", ")} }`;

const OTHER: Readonly<Record<string, string>> = {
    fill: "a colour, a gradient or a picture, or a list of them",
    layers: "a list of `materialLayers3d`, topmost first",
    lighting: "a `lighting3d` of its own, in place of the stage's",
};
const materialField = (key: string, field: MaterialField): string => {
    if (field.kind === "number") {
        const { min, max, unit } = field;
        const range = min !== undefined && max !== undefined ? `, ${min} to ${max}` : min !== undefined ? `, ${min} or more` : "";
        return `a number${range}${unit ? ` (${unit})` : ""}`;
    }
    if (field.kind === "enum") return `one of ${field.options.map((o) => JSON.stringify(o)).join(", ")}`;
    return field.kind === "color" ? "a colour" : field.kind === "boolean" ? "true or false" : OTHER[key] ?? field.kind;
};
const materialFields = (fields: Readonly<Record<string, MaterialField>>) => Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, materialField(key, field)]));
const materialDefaults = (fields: Readonly<Record<string, MaterialField>>) =>
    Object.fromEntries(Object.entries(fields).flatMap(([key, field]) => ("default" in field && field.default !== undefined ? [[key, field.default]] : [])));

const { opacity: _own, ...COMMON } = COMMON_FIELDS;

const KINDS: Readonly<Record<string, ValueKind3D>> = {
    lights: {
        list: true,
        types: written(Object.fromEntries(LIGHT_TYPES.map((type) => [type, [...(type === "shader" ? SCRIPT : []), ...lightFields3D(type)]]))),
        fields: {
            ...saysOf(lightFits3D("shader")), ...script("a `fn light`, a `fn shadow` or both"),
            shadow: "true, false, or `{ type: \"shader\", source }` with a `fn shadow`",
        },
        defaults: untyped(LIGHT_DEFAULTS),
    },
    lighting3d: {
        types: written(LIGHTING_FIELDS),
        fields: { ramp: "a picture of the bands, dark on its left and bright on its right", ...script("`fn respond`, `fn bounce` or both, or a `fn lighting`") },
    },
    tone3d: {
        says: "null for light as it is",
        types: Object.fromEntries(TONE_TYPES.map((type) => [type, type === "shader" ? SCRIPT : []])),
        fields: script("a `fn tone`"),
    },
    post3d: {
        list: true,
        types: written(STAGE_POST_FIELDS),
        fields: { ...fieldsIn(STAGE_POST_FIELDS), ...script("a `fn post`") },
        defaults: untyped(STAGE_POST_DEFAULTS),
    },
    environment3d: {
        says: "null for none",
        types: written(STAGE_ENVIRONMENT_FIELDS),
        fields: {
            ...fieldsIn(STAGE_ENVIRONMENT_FIELDS), ...script("a `fn sky`"),
            panels: `the studio's lights, a list of \`{ ${Object.keys(PANEL_FITS).join(", ")} }\``,
        },
        defaults: { "": STAGE_ENVIRONMENT_DEFAULTS },
    },
    fog3d: {
        says: "null for none",
        types: written(STAGE_FOG_FIELDS),
        fields: { ...fieldsIn(STAGE_FOG_FIELDS), ...script("a `fn medium`") },
        defaults: untyped(STAGE_FOG_DEFAULTS),
    },
    shadows3d: { says: ENTRY_FITS.shadows.says },
    clock3d: { says: ENTRY_FITS.clock.says },
    indirect3d: {
        says: "true or false",
        every: ["strength", "reach", "bounce", "rays"],
        fields: saysOf(INDIRECT_FITS),
    },
    material3d: {
        says: "one without a `type`, which is lit",
        types: {
            lit: Object.keys({ ...BASIC_FIELDS, ...OWN_FIELDS, ...MATERIAL_GROUPS }),
            ...written(Object.fromEntries(Object.entries(OF_KIND).map(([type, own]) => [type, Object.keys(own)]))),
        },
        every: Object.keys(COMMON),
        fields: {
            ...materialFields(BASIC_FIELDS), ...materialFields(OWN_FIELDS), ...materialFields(COMMON),
            ...Object.fromEntries(Object.entries(MATERIAL_GROUPS).map(([name, fields]) => [name, group(fields)])),
            ...script("a `fn surface` or a `fn shade`, a `fn vertex` or both"),
            mirror: `${group(MATERIAL_GROUPS.mirror)}, and on a surface true or false`,
            color: "a colour",
            map: "a picture",
            size: "how wide a dot is: in the scene's units, or in pixels without `sizeAttenuation`",
            sizeAttenuation: "true or false: what is far is smaller",
            width: "in pixels, where the line's `stroke` has no weight",
            dashSize: "a number", gapSize: "a number",
            scale: "how many of its dashes and gaps lie in the length of one",
            rotation: "degrees",
            reach: "how far a `fn vertex` moves a point at most, in metres",
            fallback: "the material it has where the script doesn't compile",
        },
        defaults: { lit: { ...materialDefaults(BASIC_FIELDS), ...materialDefaults(OWN_FIELDS) }, "": materialDefaults(COMMON) },
    },
    materialParts3d: { says: "by the name of a part, a `material3d` for it" },
    materialLayers3d: {
        list: true,
        every: LAYER_WORDS,
        fields: {
            name: "for a list a person reads",
            hidden: "true or false: kept, and not drawn",
            strength: "a number, 0 to 1",
            material: "a `material3d`; without a `fill` it changes only what it states of what is under it",
            mask: "where it lies, a `mask3d` or a list of them, where all of them say so; everywhere while unset",
            height: "how far it stands above the surface, in metres, below 0 into it",
        },
        defaults: { "": { strength: 1, height: 0 } },
    },
    mask3d: {
        types: written(MASK_FIELDS),
        fields: {
            spread: "a number, 0 to 1: how much of the place it covers",
            width: "how far from the edge it reaches, in metres",
            softness: "a number, 0 to 1: how soft its border is",
            noise: "what moves its border, `{ scale, seed }`, or null for a clean one",
            scale: "of noise, how many features a metre has; of a picture, how many times it lies across",
            seed: "a number: another one, another pattern",
            picture: "a picture, covered where it is light",
            ...script("a `fn mask`"),
        },
    },
    surface3d: { every: SCRIPT, fields: script("a `fn surface` or a `fn shade`, a `fn vertex` or both") },
};

/** The kinds a field of another holds. */
const HOLDS: Readonly<Record<string, readonly string[]>> = {
    material3d: ["materialLayers3d", "lighting3d"], materialParts3d: ["material3d"], materialLayers3d: ["mask3d"],
};

function fieldsIn(types: Readonly<Record<string, readonly string[]>>): Record<string, string> {
    return Object.fromEntries(Object.values(types).flat().flatMap((key) => (Object.hasOwn(STAGE_FIELD_FITS, key) ? [[key, STAGE_FIELD_FITS[key].says]] : [])));
}

/** What `kinds`, as properties name theirs, hold and how it is written, with the kinds those hold in turn. */
export function valueKinds3D(kinds: Iterable<string | undefined>): Record<string, ValueKind3D> {
    const out: Record<string, ValueKind3D> = {};
    const add = (kind: string | undefined) => {
        if (kind === undefined || !Object.hasOwn(KINDS, kind) || Object.hasOwn(out, kind)) return;
        out[kind] = KINDS[kind];
        HOLDS[kind]?.forEach(add);
    };
    for (const kind of kinds) add(kind);
    return out;
}

// The slice of JSON Schema 2020-12 that theme.schema.json uses, enough to validate a theme against it in a test
// without a validator dependency: type, const, enum, pattern, min/max, required, properties,
// additionalProperties, minProperties, items, anyOf, oneOf and local $ref.

type Schema = Record<string, unknown> | boolean;

const typeOf = (value: unknown): string =>
    value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;

/** Every place `value` breaks `schema`, as `path: reason`. */
export function validate(root: Record<string, unknown>, value: unknown): string[] {
    const errors: string[] = [];
    const resolve = (ref: string): Schema => ref.slice(2).split("/").reduce<Record<string, unknown>>((node, key) => node[key] as Record<string, unknown>, root);
    const visit = (schema: Schema, v: unknown, path: string, out: string[]): void => {
        if (schema === true) return;
        if (schema === false) return void out.push(`${path}: not allowed`);
        if (typeof schema.$ref === "string") visit(resolve(schema.$ref), v, path, out);
        if (typeof schema.type === "string") {
            const t = typeOf(v);
            if (!(t === schema.type || (schema.type === "number" && t === "integer"))) return void out.push(`${path}: is ${t}, not ${schema.type}`);
        }
        if ("const" in schema && JSON.stringify(schema.const) !== JSON.stringify(v)) out.push(`${path}: is not ${JSON.stringify(schema.const)}`);
        if (Array.isArray(schema.enum) && !schema.enum.includes(v)) out.push(`${path}: is not one of ${schema.enum.join(", ")}`);
        if (typeof v === "string") {
            if (typeof schema.pattern === "string" && !new RegExp(schema.pattern, "u").test(v)) out.push(`${path}: does not match ${schema.pattern}`);
            if (typeof schema.minLength === "number" && v.length < schema.minLength) out.push(`${path}: too short`);
        }
        if (typeof v === "number") {
            if (typeof schema.minimum === "number" && v < schema.minimum) out.push(`${path}: below ${schema.minimum}`);
            if (typeof schema.maximum === "number" && v > schema.maximum) out.push(`${path}: above ${schema.maximum}`);
        }
        if (Array.isArray(v) && schema.items !== undefined) v.forEach((item, i) => visit(schema.items as Schema, item, `${path}[${i}]`, out));
        if (v !== null && typeof v === "object" && !Array.isArray(v)) {
            const record = v as Record<string, unknown>;
            const properties = (schema.properties ?? {}) as Record<string, Schema>;
            for (const key of (schema.required ?? []) as string[]) if (!(key in record)) out.push(`${path}: lacks ${key}`);
            if (typeof schema.minProperties === "number" && Object.keys(record).length < schema.minProperties) out.push(`${path}: too few keys`);
            for (const [key, item] of Object.entries(record)) {
                if (key in properties) visit(properties[key], item, `${path}.${key}`, out);
                else if (schema.additionalProperties !== undefined) visit(schema.additionalProperties as Schema, item, `${path}.${key}`, out);
            }
        }
        if (Array.isArray(schema.anyOf) && !schema.anyOf.some((s: Schema) => { const o: string[] = []; visit(s, v, path, o); return o.length === 0; })) {
            out.push(`${path}: matches none of anyOf`);
        }
        if (Array.isArray(schema.oneOf)) {
            const matches = schema.oneOf.filter((s: Schema) => { const o: string[] = []; visit(s, v, path, o); return o.length === 0; }).length;
            if (matches !== 1) out.push(`${path}: matches ${matches} of oneOf, not 1`);
        }
    };
    visit(root, value, "$", errors);
    return errors;
}

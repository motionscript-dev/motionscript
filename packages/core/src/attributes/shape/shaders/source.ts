/**
 * WGSL as a builder takes it: the text, or the file it is in, `{ file: "look/ink.wgsl" }`, by its path from the file that
 * names it. What loads a project's components puts the file's text in its place (`bundleNodeFiles`), so nothing that draws reads one.
 */
export type ShaderCode = string | { readonly file: string };

/** The text `code` holds, or a `TypeError` that says what it holds instead. */
export function shaderText(where: string, code: unknown): string {
    const { file, source } = typeof code === "object" && code !== null ? code as { file?: unknown; source?: unknown } : { file: undefined, source: code };
    if (file !== undefined && source !== undefined) throw new TypeError(`${where} is given both a \`file\` and its WGSL. Keep one.`);
    if (file !== undefined) throw new TypeError(unreadShaderFile(where, file));
    if (typeof source === "string" && source.trim() !== "") return source;
    throw new TypeError(`${where} needs its WGSL source, a string, or \`{ file: "….wgsl" }\`.`);
}

export function unreadShaderFile(where: string, file: unknown): string {
    return `${where} names the file ${JSON.stringify(file)}, which was not read: a component names its own \`.wgsl\` files in quotes, \`{ file: "look.wgsl" }\`, and is loaded from its folder. Elsewhere, give the text.`;
}

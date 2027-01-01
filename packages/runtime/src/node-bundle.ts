/**
 * One script from a component's files: the format a host registers with `registerNode`. A component is a folder,
 * `node.tsx` plus any `.ts`, `.tsx`, `.js`, `.jsx` or `.json` files beside it; its relative imports are inlined and
 * its bare ones (`@motionscript/sdk/v1`, a kit's `/v1`) are left as `require` calls the registry answers from the
 * sdk and its `modules`, so a component never carries a second copy of core. esbuild is the host's, injected:
 * native in Node, esbuild-wasm in a page.
 */
import { SHARED_CODE, SHARED_FILE } from "@motionscript/core";


/** The file a component's own `export default component2d({ … })` lives in. */
export const NODE_ENTRY = "node.tsx";

/** The folder beside a kit's components that holds what they share; a component imports it as `../shared/<file>`. */
export const SHARED_DIR = "shared";

/** The code a kit's components share. */
export interface SharedCode {
    kit: string;
    /** By path inside `shared/`, `/`-separated. */
    files: Readonly<Record<string, string>>;
}

/** Starts every bundle, so compiling one again hands it back untouched. */
export const BUNDLED_MARK = "/* motionscript:bundled */\n";

/** The extensions of a component's source files. */
export const NODE_SOURCE_EXTENSIONS: readonly string[] = [".tsx", ".ts", ".jsx", ".js", ".json"];

/**
 * The extensions of media a component may keep beside its source and import (`import logo from "./assets/logo.png"`).
 * Such an import is the asset's manifest key, a string: a bundle's files hold that key as the media file's text.
 */
export const NODE_ASSET_EXTENSIONS: readonly string[] = [
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".mp4", ".webm", ".mov", ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac",
    ".glb", ".hdr", ".exr", ".csv", ".tsv",
];

/** What a bundle needs of esbuild's `build`: native esbuild and esbuild-wasm both answer it. */
export interface NodeBundler {
    build(options: Record<string, unknown>): Promise<{ outputFiles?: ReadonlyArray<{ text: string }> }>;
}

// As `DYNAMIC_NODE_TRANSFORM` (which imports this file, so it is not imported back), for a bundle.
const NODE_TRANSFORM = { format: "cjs", target: "es2020", tsconfigRaw: { compilerOptions: {} } } as const;

/** `source` with every comment turned to spaces, string literals kept and offsets unchanged. */
export function blankComments(source: string): string {
    let out = "";
    let i = 0;
    while (i < source.length) {
        const two = source.slice(i, i + 2);
        if (two === "//") {
            const end = source.indexOf("\n", i);
            const stop = end === -1 ? source.length : end;
            out += " ".repeat(stop - i);
            i = stop;
        } else if (two === "/*") {
            const end = source.indexOf("*/", i + 2);
            const stop = end === -1 ? source.length : end + 2;
            out += source.slice(i, stop).replace(/[^\n]/g, " ");
            i = stop;
        } else if (source[i] === '"' || source[i] === "'" || source[i] === "`") {
            const stop = stringEnd(source, i);
            out += source.slice(i, stop);
            i = stop;
        } else {
            out += source[i];
            i++;
        }
    }
    return out;
}

function stringEnd(text: string, at: number): number {
    const quote = text[at];
    let j = at + 1;
    while (j < text.length && text[j] !== quote) {
        if (text[j] === "\\") j++;
        j++;
    }
    return Math.min(j + 1, text.length);
}

const CALL = String.raw`\bcomponent(?:2d|3d|Audio)\s*\(\s*\{`;
const WRAPPERS = String.raw`(?:[\w$.]+\s*\(\s*)*`;
const SHAPES: readonly RegExp[] = [
    new RegExp(String.raw`\bexport\s+default\s+${WRAPPERS}${CALL}`, "g"),
    new RegExp(String.raw`\bexport\s+const\s+[\w$]+\s*(?::[^=]*)?=\s*${WRAPPERS}${CALL}`, "g"),
    new RegExp(CALL, "g"),
];
const KEY = /key\s*:\s*(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/y;
const QUOTED_KEY = /(["'])key\1\s*:\s*(["'`])((?:\\.|(?!\2)[^\\\n])*)\2/y;

/** The `key` literal directly inside the object opening at `open`. */
function topLevelKey(text: string, open: number): string | null {
    let depth = 0;
    let expectProperty = true;
    for (let i = open + 1; i < text.length;) {
        const c = text[i];
        if (c === '"' || c === "'" || c === "`") {
            if (depth === 0 && expectProperty) {
                QUOTED_KEY.lastIndex = i;
                const m = QUOTED_KEY.exec(text);
                if (m && (m[2] !== "`" || !m[3].includes("${"))) return m[3];
            }
            i = stringEnd(text, i);
            expectProperty = false;
            continue;
        }
        if (c === "{" || c === "[" || c === "(") depth++;
        else if (c === "}" || c === "]" || c === ")") {
            if (depth === 0) return null;
            depth--;
        } else if (depth === 0) {
            if (c === ",") expectProperty = true;
            else if (expectProperty && /[A-Za-z_$]/.test(c)) {
                KEY.lastIndex = i;
                const m = KEY.exec(text);
                if (m && (m[1] !== "`" || !m[2].includes("${"))) return m[2];
                expectProperty = false;
            } else if (!/\s/.test(c)) expectProperty = false;
        }
        i++;
    }
    return null;
}

/**
 * The key a component source declares (`component2d({ key: "…" })`): the exported call's (`export default`, then an
 * `export const`), else a lone call's; `null` where it states none, or several could be meant.
 */
export function componentKeyOf(source: string): string | null {
    const text = blankComments(source);
    for (const [i, shape] of SHAPES.entries()) {
        const found: string[] = [];
        for (const match of text.matchAll(shape)) {
            const key = topLevelKey(text, (match.index ?? 0) + match[0].length - 1);
            if (key) found.push(key);
        }
        if (found.length === 1) return found[0];
        if (found.length > 1) return i === SHAPES.length - 1 ? null : found[0];
    }
    return null;
}

/** How a source hands over its component: as its default export, as the export carrying its key, or not at all. */
export type NodeExport = { kind: "default" } | { kind: "keyed"; key: string };

export function nodeExportOf(source: string): NodeExport | null {
    if (/export\s+default\s/.test(blankComments(source))) return { kind: "default" };
    const key = componentKeyOf(source);
    return key ? { kind: "keyed", key } : null;
}

function dirOf(path: string): string {
    const at = path.lastIndexOf("/");
    return at === -1 ? "" : path.slice(0, at);
}

/** `./a/../b` from `dir`, as a key of the component's files without its extension; `../x` once it leaves the folder. */
function joined(dir: string, specifier: string): string {
    const parts = dir ? dir.split("/") : [];
    for (const part of specifier.split("/")) {
        if (part === "" || part === ".") continue;
        if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") parts.pop();
        else parts.push(part);
    }
    return parts.join("/");
}

const SUFFIXES = ["", ".tsx", ".ts", ".jsx", ".js", "/index.tsx", "/index.ts"];

/** The file a relative import names among the component's own (paths relative to its folder, `/`-separated), or `null`. */
export function resolveNodeImport(files: Readonly<Record<string, string>>, importer: string, specifier: string): string | null {
    return fileNamed(files, joined(dirOf(importer), specifier));
}

function fileNamed(files: Readonly<Record<string, string>>, path: string): string | null {
    return SUFFIXES.map((suffix) => path + suffix).find((name) => Object.hasOwn(files, name)) ?? null;
}

/** The path inside the kit's `shared/` a component's import names (its extension as written), or `null` when it names none. */
export function sharedImport(importer: string, specifier: string): string | null {
    if (!specifier.startsWith(".")) return null;
    const path = joined(dirOf(importer), specifier);
    return path.startsWith(`../${SHARED_DIR}/`) ? path.slice(SHARED_DIR.length + 4) : null;
}

/** A `.tsx` or `.jsx` file compiles as plain TS or JS (a component has no JSX runtime), and media as its key. */
function loaderOf(path: string): string {
    const ext = path.slice(path.lastIndexOf(".") + 1);
    if (NODE_ASSET_EXTENSIONS.includes(`.${ext.toLowerCase()}`)) return "text";
    return ({ ts: "ts", tsx: "ts", js: "js", jsx: "js", json: "json" } as Record<string, string>)[ext] ?? "ts";
}

/**
 * One script from a component's files, {@link NODE_ENTRY} first: its component becomes the default export a
 * registry takes (a source that exports it by name is found by its key), every relative import is inlined, and every
 * bare one is left for the registry's `require`. Throws esbuild's error, with each message's file and line, when a
 * file does not compile or imports one the folder lacks.
 *
 * What it imports from its kit's `shared/` is not inlined: the script carries that code as one function, which a
 * registry runs once for every component that carries the same.
 */
export async function bundleNodeFiles(esbuild: NodeBundler, files: Readonly<Record<string, string>>, shared?: SharedCode): Promise<string> {
    const main = files[NODE_ENTRY];
    if (main === undefined) throw new Error(`A component needs a ${NODE_ENTRY}.`);
    const exported = nodeExportOf(main);
    if (!exported) throw new Error(`${NODE_ENTRY} exports no component: \`export default component2d({ key: "…", … })\`.`);
    const text = await build(esbuild, {
        namespace: "node",
        files,
        entry: exported.kind === "default"
            ? `export { default } from "./${NODE_ENTRY}"`
            : `import * as main from "./${NODE_ENTRY}"\n` +
            `export default Object.values(main).find((value) => typeof value === "function" && value.key === ${JSON.stringify(exported.key)})`,
        outside(importer, specifier) {
            const wanted = sharedImport(importer, specifier);
            if (wanted === null) return { errors: [{ text: `"${specifier}" is not a file of this component.` }] };
            const file = fileNamed(shared?.files ?? {}, wanted);
            return file ? { path: SHARED_FILE + file, external: true } : { errors: [{ text: shared ? `"${specifier}" is not in the kit's shared code.` : `"${specifier}" is not there: components that share code lie in one folder, as components/<name>/<component>/, with it in components/<name>/shared/.` }] };
        },
    });
    if (!shared || !text.includes(`require("${SHARED_FILE}`)) return BUNDLED_MARK + text;
    const code = await build(esbuild, {
        namespace: SHARED_DIR,
        files: shared.files,
        entry: `module.exports = {${Object.keys(shared.files).sort().map((path) => `${JSON.stringify(path)}: () => require(${JSON.stringify(`./${path}`)})`).join(", ")}}`,
        outside: (_, specifier) => ({ errors: [{ text: `"${specifier}" is not in the shared code.` }] }),
    });
    return `${BUNDLED_MARK}require = require("${SHARED_CODE}").link(require, ${JSON.stringify(shared.kit)}, function (module, exports, require) {\n${code}\n});\n${text}`;
}

interface Bundled {
    /** Names each file in an error: `node:parts/axis.ts`. */
    namespace: string;
    files: Readonly<Record<string, string>>;
    /** The script the bundle starts from. */
    entry: string;
    /** What a relative import none of `files` answers resolves to. */
    outside(importer: string, specifier: string): object;
}

async function build(esbuild: NodeBundler, { namespace, files, entry, outside }: Bundled): Promise<string> {
    const result = await esbuild.build({
        ...NODE_TRANSFORM,
        entryPoints: ["entry"],
        bundle: true,
        write: false,
        platform: "neutral",
        logLevel: "silent",
        plugins: [{
            name: `${namespace}-files`,
            setup(build: NodeBuildHooks) {
                build.onResolve({ filter: /.*/ }, (args) => {
                    if (args.kind === "entry-point") return { path: "entry", namespace: "entry" };
                    if (!args.path.startsWith(".")) return { path: args.path, external: true };
                    const importer = args.namespace === "entry" ? "" : args.importer;
                    const path = resolveNodeImport(files, importer, args.path);
                    return path === null ? outside(importer, args.path) : { path, namespace };
                });
                build.onLoad({ filter: /.*/, namespace: "entry" }, () => ({
                    contents: entry,
                    loader: "ts",
                }));
                build.onLoad({ filter: /.*/, namespace }, (args) => ({ contents: files[args.path], loader: loaderOf(args.path) }));
            },
        }],
    });
    const text = result.outputFiles?.[0]?.text;
    if (text === undefined) throw new Error("esbuild wrote no bundle.");
    return text;
}

/** The slice of esbuild's plugin API a bundle uses. */
interface NodeBuildHooks {
    onResolve(
        options: { filter: RegExp },
        callback: (args: { path: string; kind: string; namespace: string; importer: string }) => object,
    ): void;
    onLoad(options: { filter: RegExp; namespace: string }, callback: (args: { path: string }) => object): void;
}

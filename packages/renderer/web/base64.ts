// `import text from "package/file?base64"`: a binary file as text, for what a lazy chunk carries whole.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Plugin } from "vite";

const QUERY = "?base64";

export function base64(): Plugin {
    const require = createRequire(import.meta.url);
    return {
        name: "renderer-base64",
        enforce: "pre",
        resolveId(id) {
            if (id.endsWith(QUERY)) return `\0${require.resolve(id.slice(0, -QUERY.length))}${QUERY}`;
        },
        load(id) {
            if (id.startsWith("\0") && id.endsWith(QUERY)) return `export default ${JSON.stringify(readFileSync(id.slice(1, -QUERY.length)).toString("base64"))}`;
        },
    };
}

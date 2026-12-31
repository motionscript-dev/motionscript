import type { Plugin } from "vite";

const NODE = 'ENVIRONMENT_IS_NODE=typeof process=="object"', EXPORT = "if (typeof exports === 'object' && typeof module === 'object')";

/** Basis Universal's loader is a script for a page or for Node's `require`: made a module, and handed its binary it needs neither. */
export function basisAnywhere(): Plugin {
    return {
        name: "renderer-basis",
        enforce: "pre",
        transform(code, id) {
            if (!id.replace(/\?.*/, "").endsWith("basis_transcoder.js")) return;
            if (!code.includes(NODE) || !code.includes(EXPORT)) throw new Error("Basis Universal's loader changed: see basisAnywhere");
            return `${code.slice(0, code.indexOf(EXPORT)).replace(NODE, "ENVIRONMENT_IS_NODE=false").replace(/require\("\w+"\)/g, "undefined")}export default BASIS;\n`;
        },
    };
}

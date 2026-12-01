import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Lint refuses platform globals in `src/` (eslint.config.js); this checks the same from the source text, so a disabled
 * rule or a `// eslint-disable` cannot let one through. Runtime runs in a page, Node, Bun and Deno alike: anything a
 * platform has, it passes in.
 */

const SRC = fileURLToPath(new URL("../src", import.meta.url));
const FORBIDDEN = [
    /\bnew (OfflineAudioContext|AudioContext|OffscreenCanvas|Image)\b/,
    /\b(window|document|navigator)\./,
    /\bfetch\(/,
    /\b(process|Buffer|Deno|Bun)\./,
    /from ["']node:/,
    /eslint-disable/,
];

function files(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith(".ts") ? [join(dir, entry.name)] : []);
}

describe("runtime's source", () => {
    it.each(files(SRC).map((file) => [file.slice(SRC.length + 1), file]))("%s names no platform global", (_name, file) => {
        const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
        for (const pattern of FORBIDDEN) expect(code).not.toMatch(pattern);
    });
});

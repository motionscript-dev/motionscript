import { describe, expect, it } from "vitest";
import * as kit from "../unstable";

// The kit has no Node types, so the files are read through Vite, which the tests run under.
declare global {
    interface ImportMeta {
        glob<T>(pattern: string, options: { eager: true; query?: string; import?: string }): Record<string, T>;
    }
}

interface Registry {
    items: { name: string; root: string; files: string[] }[];
}
const registry = Object.values(import.meta.glob<Registry>("../../registry.json", { eager: true, import: "default" }))[0];
/** Every source file of the kit, keyed by its path from the package root (`src/...`). */
const sources = Object.fromEntries(
    Object.entries(import.meta.glob<string>("../**/*.ts", { eager: true, query: "?raw", import: "default" }))
        .map(([path, text]) => [`src/${path.slice(3)}`, text]),
);

/** `a/b/../c` as `a/c`. */
function normalize(path: string): string {
    const parts: string[] = [];
    for (const part of path.split("/")) {
        if (part === "..") parts.pop();
        else if (part !== "." && part !== "") parts.push(part);
    }
    return parts.join("/");
}
const dirname = (path: string) => path.slice(0, path.lastIndexOf("/"));

/** The values a file imports by name from each relative path; type-only imports are left out. */
function valueImports(source: string): { from: string; names: string[] }[] {
    const found: { from: string; names: string[] }[] = [];
    for (const match of source.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s*from\s*["'](\.[^"']+)["']/g)) {
        if (match[1]) continue;
        const names = match[2]
            .split(",")
            .map((part) => part.trim())
            .filter((part) => part && !part.startsWith("type "))
            .map((part) => part.split(/\s+as\s+/)[0]);
        found.push({ from: match[3], names });
    }
    return found;
}

// A copied component reaches every file it is not copied with through the kit entry, so a name missing
// there is undefined in the copy, with no error.
describe("the registry's items", () => {
    it.each(registry.items.map((item) => [item.name, item] as const))("%s imports only what the kit exports", (_name, item) => {
        const copied = new Set(item.files.map((file) => normalize(`${item.root}/${file}`)));
        const missing: string[] = [];
        for (const file of item.files) {
            const path = normalize(`${item.root}/${file}`);
            for (const { from, names } of valueImports(sources[path])) {
                const target = normalize(`${dirname(path)}/${from}`);
                if (copied.has(`${target}.ts`) || copied.has(target)) continue;
                for (const name of names) if (!(name in kit)) missing.push(`${name} (${file} from ${from})`);
            }
        }
        expect(missing).toEqual([]);
    });
});

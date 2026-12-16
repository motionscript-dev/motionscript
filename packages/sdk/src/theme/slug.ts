/** A lowercase slug: letters and digits in runs joined by single hyphens (`sea-blue`, `series-2`). */
export const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * The id an entry named `name` gets: its name as a lowercase slug (`"Sea blue"` → `sea-blue`), with `-2`, `-3`…
 * added while `taken` has it. A name with no letter or digit becomes `untitled`.
 */
export function slugId(name: string, taken: Iterable<string> = []): string {
    const base = name
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "untitled";
    const used = taken instanceof Set ? (taken as ReadonlySet<string>) : new Set(taken);
    if (!used.has(base)) return base;
    let n = 2;
    while (used.has(`${base}-${n}`)) n += 1;
    return `${base}-${n}`;
}

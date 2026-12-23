import { structureId, compoundId } from "./catalogue"
import { BIO_DATA_VERSION, type BioIndex } from "./format"
import { readMolecule } from "./parse"

/**
 * Answers a data key (`v1/structures/2DN2`, `v1/compounds/CFF`, `v1/index`) with the file, parsed or as text, or
 * `null` when this source does not have it. A throw means "could not tell" (offline, a 500) and is retried on the next
 * load.
 */
export type BioSource = (key: string) => Promise<unknown>

/** Fetches `<base>/<key>.json`, the layout of the package's `data/`; `base` may instead map a key to its URL. */
export function bioUrlSource(base: string | ((key: string) => string), init?: RequestInit): BioSource {
    return async (key) => {
        const url = typeof base === "function" ? base(key) : `${base.replace(/\/+$/, "")}/${key}.json`
        const response = await fetch(url, init)
        // Some object stores answer a missing key with 400, not 404.
        if (response.status === 404 || response.status === 400) return null
        if (!response.ok) throw new Error(`${url} → HTTP ${response.status}`)
        return response.text()
    }
}

/** Wraps a function returning the file as text, bytes or parsed JSON (e.g. `fs.readFile`). */
export function bioLoaderSource(load: (key: string) => Promise<string | ArrayBuffer | Uint8Array | object | null | undefined>): BioSource {
    return async (key) => {
        const value = await load(key)
        if (value == null) return null
        return value instanceof ArrayBuffer || value instanceof Uint8Array ? new TextDecoder().decode(value) : value
    }
}

const RCSB_FILES = "https://files.rcsb.org"

/**
 * Any of the Protein Data Bank's 200,000 entries, straight from its servers. Never on by itself: a render then waits
 * on, and depends on, someone else's machines.
 */
export function rcsbSource(init?: RequestInit): BioSource {
    return bioUrlSource((key) => {
        const [, kind, id] = key.split("/") as [string, string, string?]
        return kind === "compounds" ? `${RCSB_FILES}/ligands/download/${id}.cif` : `${RCSB_FILES}/download/${id ?? kind}.cif`
    }, init)
}

export function structureKey(id: string): string {
    return `${BIO_DATA_VERSION}/structures/${structureId(id)}`
}

export function compoundKey(id: string): string {
    return `${BIO_DATA_VERSION}/compounds/${compoundId(id)}`
}

class BioRegistry {
    private sources: BioSource[] = []
    private readonly defined = new Map<string, unknown>()
    private changes = 0

    /** Bumps whenever a source or a definition is added or removed. */
    get generation(): number {
        return this.changes
    }

    get hasSources(): boolean {
        return this.sources.length > 0 || this.defined.size > 0
    }

    /** Adds a source after every source already registered. Returns its removal. */
    use(source: BioSource): () => void {
        this.sources.push(source)
        this.changes++
        return () => {
            const i = this.sources.indexOf(source)
            if (i < 0) return
            this.sources.splice(i, 1)
            this.changes++
        }
    }

    /**
     * Molecules under names of your choosing, each a file's text (mmCIF, PDB, SDF) or this package's JSON, asked before
     * any source. Throws on one it cannot read.
     */
    define(files: Readonly<Record<string, string | object>>): () => void {
        const added = Object.entries(files).map(([name, data]) => {
            const molecule = readMolecule(data, name)
            // By its catalogue name a molecule of the catalogue is the one replaced.
            const key = "structure" in molecule ? structureKey(name) : compoundKey(name)
            this.defined.set(key, molecule)
            return [key, molecule] as const
        })
        this.changes++
        return () => {
            for (const [key, molecule] of added) if (this.defined.get(key) === molecule) this.defined.delete(key)
            this.changes++
        }
    }

    /** Removes every source and definition, for tests. */
    reset(): void {
        this.sources = []
        this.defined.clear()
        this.changes++
    }

    definition(key: string): unknown {
        return this.defined.get(key)
    }

    /**
     * Asks each source in registration order; the first answer wins. `null` only when every source answered that it has
     * no such file.
     */
    async resolve(key: string): Promise<unknown> {
        if (this.sources.length === 0) throw new Error("no source of molecules is registered: call bioRegistry.use(bioUrlSource(…)) before rendering")
        let failure: unknown = null
        for (const source of [...this.sources]) {
            try {
                const value = await source(key)
                if (value != null) return value
            } catch (error) {
                failure ??= error
            }
        }
        if (failure) throw failure
        return null
    }

    /** Every molecule the sources list, for a picker. */
    async index(): Promise<BioIndex | null> {
        const value = await this.resolve(`${BIO_DATA_VERSION}/index`)
        return (typeof value === "string" ? JSON.parse(value) : value) as BioIndex | null
    }
}

export const bioRegistry = new BioRegistry()

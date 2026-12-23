import type { LoaderFn } from "@motionscript/sdk"

import type { Compound, Structure } from "./format"
import { readMolecule, type Molecule } from "./parse"
import { bioRegistry, compoundKey, structureKey } from "./registry"

const entries = new Map<string, Molecule>()
const inflight = new Map<string, Promise<void>>()
const loaders = new Map<string, LoaderFn>()
const warned = new Set<string>()

function held(key: string): Molecule | null {
    return (bioRegistry.definition(key) as Molecule | undefined) ?? entries.get(key) ?? null
}

/** A structure that has landed, `null` until then. */
export function loadedStructure(id: string): Structure | null {
    const molecule = id.trim() === "" ? null : held(structureKey(id))
    return molecule && "structure" in molecule ? molecule.structure : null
}

export function loadedCompound(id: string): Compound | null {
    const molecule = id.trim() === "" ? null : held(compoundKey(id))
    return molecule && "compound" in molecule ? molecule.compound : null
}

function warn(key: string, ...said: unknown[]): void {
    if (warned.has(key)) return
    warned.add(key)
    console.warn(...said)
}

async function fetchEntry(key: string): Promise<void> {
    let molecule: Molecule | null = null
    try {
        const data = await bioRegistry.resolve(key)
        if (data == null) warn(key, `[biology] no source has ${key}`)
        else molecule = readMolecule(data, key.slice(key.lastIndexOf("/") + 1))
        if (molecule) warned.delete(key)
    } catch (error) {
        warn(key, `[biology] could not load ${key}:`, error)
    }
    if (molecule) entries.set(key, molecule)
}

/**
 * Loads one file into the cache every engine in the process shares. Never rejects: a rejected loader is retried on every
 * tick and fails an export outright, where a recorded failure draws nothing and is tried again by the next call.
 */
export function loadBioFile(key: string): Promise<void> {
    if (held(key)) return Promise.resolve()
    let job = inflight.get(key)
    if (!job) {
        job = fetchEntry(key).finally(() => inflight.delete(key))
        inflight.set(key, job)
    }
    return job
}

/** The loader a node declares for a file: one function per key, so every node that needs the file declares the same one. */
export function bioLoader(key: string): LoaderFn {
    let load = loaders.get(key)
    if (!load) loaders.set(key, (load = async () => loadBioFile(key)))
    return load
}

/** Forgets every loaded file, for tests. */
export function clearBioFiles(): void {
    entries.clear()
    inflight.clear()
    warned.clear()
}

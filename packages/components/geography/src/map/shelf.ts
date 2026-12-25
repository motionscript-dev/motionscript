import type { LoadTask } from "@motionscript/sdk"

import { missed } from "./queue"
import { tileReader } from "./tiles"

/** The `feature` of the issue a map reports when tiles it draws could not be loaded: one, however many tiles. */
export const TILES_FEATURE = "geo:tiles"

interface Entry<T> {
    value: T | null | undefined
    /** Why it, or a tile it is made from, could not be read. It stands as it is until it is asked for again. */
    failure: string | null
    holds: number
}

/** Where a tile is had from: a shelf, or a worker's. */
export interface Source<T> {
    get(key: string): Promise<T | null>
    failure(key: string): string | null
}

/** Reads a tile that another is made from, which is then as failed as it is. */
export type Need = <U>(from: Source<U>, key: string) => Promise<U | null>

const shelves: Shelf<unknown>[] = []

/**
 * Decoded tiles, shared by every map in the process. A tile is held while some frame near the playhead needs it (its
 * loader is freed when that window passes) and for a while after, since a film cuts back.
 */
export class Shelf<T> implements Source<T> {
    private readonly entries = new Map<string, Entry<T>>()
    private readonly jobs = new Map<string, Promise<T | null>>()
    private readonly loaders = new Map<string, LoadTask>()
    private generation = -1

    constructor(private readonly name: string, private readonly spare: number, private readonly make: (z: number, x: number, y: number, need: Need) => Promise<T | null>) {
        shelves.push(this)
    }

    /** The tile, `null` where there is none, `undefined` while it is not here. */
    peek(key: string): T | null | undefined {
        this.renew()
        const value = this.entries.get(key)?.value
        if (value === undefined) missed(key)
        return value
    }

    /** Why the tile is not here, or not whole; `null` when nothing failed. */
    failure(key: string): string | null {
        return this.entries.get(key)?.failure ?? null
    }

    /** Loads the tile. Never rejects: a rejected loader fails an export outright, where a tile that failed leaves its place empty, is reported (see {@link loader}) and is asked for again by the next call. */
    get(key: string): Promise<T | null> {
        this.renew()
        const kept = this.entries.get(key)
        if (kept && kept.value !== undefined && kept.failure === null) {
            // The latest used is the last to go.
            this.entries.delete(key)
            this.entries.set(key, kept)
            return Promise.resolve(kept.value)
        }
        let job = this.jobs.get(key)
        if (!job) {
            const generation = tileReader().generation
            const [z, x, y] = key.split("/").map(Number)
            let failure: string | null = null
            const need: Need = async (from, of) => {
                const value = await from.get(of)
                failure ??= from.failure(of)
                return value
            }
            job = this.make(z, x, y, need)
                .then((value) => {
                    if (generation === tileReader().generation) this.put(key, value, failure)
                    return value
                })
                .catch((error: unknown) => {
                    warnOnce(`[geoMap] could not load the ${this.name} tile ${key}:`, error)
                    if (generation === tileReader().generation) this.put(key, null, error instanceof Error ? error.message : String(error))
                    return null
                })
                .finally(() => this.jobs.delete(key))
            this.jobs.set(key, job)
        }
        return job
    }

    /** One function per tile, so every map that needs it declares the same loader. */
    loader(key: string): LoadTask {
        let load = this.loaders.get(key)
        if (!load) {
            load = async (report) => {
                const entry = this.entries.get(key) ?? { value: undefined, failure: null, holds: 0 }
                entry.holds++
                this.entries.set(key, entry)
                await this.get(key)
                const failure = this.failure(key)
                if (failure !== null) report({ feature: TILES_FEATURE, message: `Some map tiles could not be loaded, so part of a map is missing: ${failure}` })
                return () => {
                    entry.holds--
                    this.trim()
                }
            }
            this.loaders.set(key, load)
        }
        return load
    }

    /** Hands the tile over: the shelf keeps nothing of it. */
    async take(key: string): Promise<{ value: T | null; failure: string | null }> {
        const value = await this.get(key)
        const failure = this.failure(key)
        this.entries.delete(key)
        return { value, failure }
    }

    clear(): void {
        for (const entry of this.entries.values()) entry.value = undefined
        this.jobs.clear()
    }

    /** Other sources answer other tiles. */
    private renew(): void {
        if (this.generation === tileReader().generation) return
        this.generation = tileReader().generation
        this.clear()
    }

    private put(key: string, value: T | null, failure: string | null): void {
        const entry = this.entries.get(key) ?? { value, failure, holds: 0 }
        entry.value = value
        entry.failure = failure
        this.entries.delete(key)
        this.entries.set(key, entry)
        this.trim()
    }

    private trim(): void {
        let spare = 0
        for (const entry of this.entries.values()) if (entry.holds === 0) spare++
        for (const [key, entry] of this.entries) {
            if (spare <= this.spare) break
            if (entry.holds > 0) continue
            this.entries.delete(key)
            spare--
        }
    }
}

const warned = new Set<string>()

function warnOnce(message: string, error: unknown): void {
    // One line a reason, not one a tile: a wrong URL fails them all.
    const reason = error instanceof Error ? error.message.replace(/\d+/g, "#") : String(error)
    if (warned.has(reason)) return
    warned.add(reason)
    console.warn(message, error)
}

/** Forgets every tile. */
export function clearShelves(): void {
    for (const shelf of shelves) shelf.clear()
    warned.clear()
}

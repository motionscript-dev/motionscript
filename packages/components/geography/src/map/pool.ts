import { blockArrays, groundPixels, landShapes, placedNames, type BlockArrays, type GroundPixels, type LandShape, type Names } from "./bake"
import { onMissed } from "./queue"
import type { Source } from "./shelf"
import { geoTiles, type GeoTileKind } from "./tiles"

/** What is made of a tile, each in one piece. */
export interface Made {
    ground: GroundPixels
    land: LandShape
    blocks: BlockArrays
    names: Names
}
export type MadeKind = keyof Made

/** What the map tells a worker. */
export type ToWorker =
    | { readonly type: "tiles"; readonly generation: number; readonly kinds: readonly GeoTileKind[] }
    | { readonly type: "make"; readonly id: number; readonly kind: MadeKind; readonly key: string }
    | { readonly type: "missed"; readonly keys: readonly string[] }
    | { readonly type: "answer"; readonly id: number; readonly value: unknown }
    | { readonly type: "failed"; readonly id: number; readonly message: string }

/** What a worker tells the map: a tile made, or bytes it needs, since the sources live with the map. */
export type FromWorker =
    | { readonly type: "made"; readonly id: number; readonly value: Made[MadeKind] | null; readonly failure: string | null }
    | { readonly type: "ask"; readonly id: number; readonly what: "resolve"; readonly kind: GeoTileKind; readonly at: readonly [z: number, x: number, y: number] }
    | { readonly type: "ask"; readonly id: number; readonly what: "deepest"; readonly kind: GeoTileKind }

/** As much of a `Worker` as is used. */
export interface GeoWorker {
    postMessage(message: unknown, transfer: ArrayBuffer[]): void
    addEventListener(type: "message", listener: (event: { data: unknown }) => void): void
    addEventListener(type: "error", listener: (event: unknown) => void): void
    terminate(): void
}

const INLINE: { readonly [K in MadeKind]: Source<Made[K]> } = { ground: groundPixels, land: landShapes, blocks: blockArrays, names: placedNames }
const KINDS: readonly GeoTileKind[] = ["map", "buildings", "terrain"]

class Hand {
    lost = false
    private generation = -1
    private next = 0
    private readonly jobs = new Map<number, { kind: MadeKind; key: string; done: (value: unknown) => void }>()
    private readonly failures = new Map<string, string>()
    private readonly sources = new Map<MadeKind, Source<unknown>>()

    private worker: GeoWorker | null = null

    constructor(private readonly start: () => GeoWorker) {}

    /** Started by the first tile: most films have no map. */
    private begin(): void {
        const failed = (reason: unknown) => {
            if (this.lost) return
            console.warn("[geoMap] a tile worker stopped, so its tiles are made beside the map:", reason)
            this.stop()
        }
        try {
            this.worker = this.start()
            this.worker.addEventListener("message", ({ data }) => this.hear(data as FromWorker))
            this.worker.addEventListener("error", (event) => failed((event as { message?: string }).message ?? event))
        } catch (error) {
            failed(error)
        }
    }

    source<K extends MadeKind>(kind: K): Source<Made[K]> {
        let source = this.sources.get(kind)
        if (!source) {
            source = {
                get: (key) => (this.lost ? INLINE[kind].get(key) : this.make(kind, key)),
                failure: (key) => (this.lost ? INLINE[kind].failure(key) : (this.failures.get(`${kind}:${key}`) ?? null)),
            }
            this.sources.set(kind, source)
        }
        return source as Source<Made[K]>
    }

    tell(message: ToWorker, transfer: ArrayBuffer[] = []): void {
        this.worker?.postMessage(message, transfer)
    }

    stop(): void {
        this.lost = true
        this.worker?.terminate()
        this.worker = null
        for (const { kind, key, done } of this.jobs.values()) void INLINE[kind].get(key).then(done)
        this.jobs.clear()
    }

    private make(kind: MadeKind, key: string): Promise<unknown> {
        if (!this.worker) this.begin()
        if (this.lost) return INLINE[kind].get(key)
        if (this.generation !== geoTiles.generation) {
            this.generation = geoTiles.generation
            this.tell({ type: "tiles", generation: this.generation, kinds: KINDS.filter((k) => geoTiles.has(k)) })
        }
        const id = this.next++
        return new Promise((done) => {
            this.jobs.set(id, { kind, key, done })
            this.tell({ type: "make", id, kind, key })
        })
    }

    private hear(message: FromWorker): void {
        if (message.type === "ask") return void this.answer(message)
        const job = this.jobs.get(message.id)
        if (!job) return
        this.jobs.delete(message.id)
        const name = `${job.kind}:${job.key}`
        if (message.failure === null) this.failures.delete(name)
        else this.failures.set(name, message.failure)
        job.done(message.value)
    }

    private async answer(ask: Extract<FromWorker, { type: "ask" }>): Promise<void> {
        const { id, kind } = ask
        try {
            if (ask.what === "deepest") return this.tell({ type: "answer", id, value: await geoTiles.deepest(kind) })
            const found = await geoTiles.resolve(kind, ...ask.at)
            // Copied: the source may keep the bytes it answered with.
            const value = found && { ...found, bytes: found.bytes.slice() }
            this.tell({ type: "answer", id, value }, value ? [value.bytes.buffer] : [])
        } catch (error) {
            this.tell({ type: "failed", id, message: error instanceof Error ? error.message : String(error) })
        }
    }
}

let hands: Hand[] = []

/** Who makes `kind` of a tile: neighbours go to one worker, which reads the data they share once. */
export function maker<K extends MadeKind>(kind: K, z: number, x: number, y: number): Source<Made[K]> {
    if (hands.length === 0) return INLINE[kind]
    const up = 2 ** Math.max(0, z - 13)
    const at = Math.floor(x / up) + Math.floor(y / up)
    return hands[((at % hands.length) + hands.length) % hands.length].source(kind)
}

/**
 * Has maps make their tiles in workers, so a page stays smooth while a map loads. `start` makes one, of a module that
 * calls `serveGeoTiles()` from `@motionscript/geography/worker`:
 *
 *   geoTileWorkers(() => new Worker(new URL("./map-worker.ts", import.meta.url), { type: "module" }))
 *
 * The tiles still come from `geoTiles`. Without workers they are made beside the map. Returns their removal.
 */
export function geoTileWorkers(start: () => GeoWorker, count = 2): () => void {
    const added = Array.from({ length: count }, () => new Hand(start))
    hands = [...hands, ...added]
    let unsaid: string[] = []
    onMissed((key) => {
        if (unsaid.push(key) > 1) return
        queueMicrotask(() => {
            for (const hand of hands) hand.tell({ type: "missed", keys: unsaid })
            unsaid = []
        })
    })
    return () => {
        hands = hands.filter((hand) => !added.includes(hand))
        for (const hand of added) hand.stop()
        if (hands.length === 0) onMissed(null)
    }
}

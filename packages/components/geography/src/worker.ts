// `@motionscript/geography/worker`: makes a map's tiles in a worker (`geoTileWorkers`). It never loads the engine.
import { blockArrays, clearBaked, groundPixels, landShapes, placedNames } from "./map/bake"
import type { FromWorker, GeoWorker, ToWorker } from "./map/pool"
import { missed } from "./map/queue"
import { readTilesFrom, type GeoTileKind, type TileReader } from "./map/tiles"

type Scope = Pick<GeoWorker, "postMessage" | "addEventListener">

/** The arrays in a value, to hand over rather than copy. */
function buffersOf(value: unknown, found = new Set<ArrayBuffer>()): Set<ArrayBuffer> {
    if (ArrayBuffer.isView(value)) found.add(value.buffer as ArrayBuffer)
    else if (Array.isArray(value)) for (const one of value) buffersOf(one, found)
    else if (value !== null && typeof value === "object") for (const one of Object.values(value)) buffersOf(one, found)
    return found
}

/** Call this once, as all a worker module does. */
export function serveGeoTiles(scope: Scope = globalThis as unknown as Scope): void {
    const say = (message: FromWorker, transfer: ArrayBuffer[] = []) => scope.postMessage(message, transfer)
    const asked = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>()
    let next = 0
    const ask = <T>(question: (id: number) => FromWorker): Promise<T> =>
        new Promise<T>((resolve, reject) => {
            const id = next++
            asked.set(id, { resolve: resolve as (value: never) => void, reject })
            say(question(id))
        })
    let kinds: readonly GeoTileKind[] = []
    let generation = -1
    const reader: TileReader = {
        get generation() { return generation },
        has: (kind) => kinds.includes(kind),
        resolve: (kind, z, x, y) => ask((id) => ({ type: "ask", id, what: "resolve", kind, at: [z, x, y] })),
        deepest: (kind) => ask((id) => ({ type: "ask", id, what: "deepest", kind })),
    }
    readTilesFrom(reader)

    const make = async ({ id, kind, key }: Extract<ToWorker, { type: "make" }>) => {
        if (kind === "ground") {
            // Kept: a tile's trees stand on its picture.
            const made = await groundPixels.get(key)
            const value = made && { paint: made.paint.slice(), borders: made.borders?.slice() ?? null }
            return say({ type: "made", id, value, failure: groundPixels.failure(key) }, [...buffersOf(value)])
        }
        const { value, failure } = await { land: landShapes, blocks: blockArrays, names: placedNames }[kind].take(key)
        say({ type: "made", id, value, failure }, kind === "names" ? [] : [...buffersOf(value)])
    }

    scope.addEventListener("message", ({ data }) => {
        const message = data as ToWorker
        if (message.type === "make") {
            make(message).catch((error: unknown) => say({ type: "made", id: message.id, value: null, failure: error instanceof Error ? error.message : String(error) }))
        } else if (message.type === "missed") message.keys.forEach(missed)
        else if (message.type === "tiles") {
            ;({ generation, kinds } = message)
            clearBaked()
        } else {
            const waiting = asked.get(message.id)
            asked.delete(message.id)
            if (message.type === "answer") waiting?.resolve(message.value as never)
            else waiting?.reject(new Error(message.message))
        }
    })
}

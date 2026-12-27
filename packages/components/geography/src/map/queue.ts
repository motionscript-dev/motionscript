import { tileKey } from "./mercator"

const TURN = 8
/** A picture that missed a tile this lately, in ms, is still showing the hole. */
const SHOWING = 300
/** How many zooms up the tiles are that a missing one may be made from. */
const MADE_FROM = 4

/** When a picture last looked for a tile that was not in. */
const holes = new Map<string, number>()

let told: ((key: string) => void) | null = null

/** Has every hole told to `tell` too: whoever makes the tiles ranks them by it. */
export function onMissed(tell: ((key: string) => void) | null): void {
    told = tell
}

/** A picture looked for the tile `key` and it was not in. */
export function missed(key: string): void {
    const now = performance.now()
    if (now - (holes.get(key) ?? -Infinity) < SHOWING / 3) return
    told?.(key)
    let [z, x, y] = key.split("/").map(Number)
    for (let up = 0; up <= MADE_FROM && z >= 0; up++) {
        const at = tileKey(z, x, y)
        holes.delete(at)
        holes.set(at, now)
        ;[z, x, y] = [z - 1, Math.floor(x / 2), Math.floor(y / 2)]
    }
    for (const [old, at] of holes) {
        if (now - at < 10_000) break
        holes.delete(old)
    }
}

/** What is made next, lowest first: a tile the picture lacks, coarse before fine; then one coming up; then one flown past. */
function rank(key: string, now: number): number {
    const at = holes.get(key)
    if (at === undefined) return 100
    return now - at < SHOWING ? Number(key.slice(0, key.indexOf("/"))) : 200
}

const queue: { readonly key: string; readonly early: number; readonly run: () => void }[] = []
let working = false
let since = 0

async function work(): Promise<void> {
    working = true
    // Jobs asked for in one go are ranked together.
    await Promise.resolve()
    while (queue.length > 0) {
        if (performance.now() - since > TURN) {
            await new Promise((resolve) => setTimeout(resolve, 0))
            since = performance.now()
        }
        const now = performance.now()
        let first = 0
        let best = Infinity
        queue.forEach(({ key, early }, i) => {
            const r = rank(key, now) - early
            if (r < best) [first, best] = [i, r]
        })
        queue.splice(first, 1)[0].run()
        await Promise.resolve()
    }
    working = false
}

/**
 * Runs the heavy jobs of the tile `key` one at a time among all the others', letting the page draw and answer between
 * them. `early` moves one ahead, in zooms.
 */
export function inTurn<T>(key: string, job: () => T, early = 0): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        queue.push({
            key,
            early,
            run: () => {
                try {
                    resolve(job())
                } catch (error) {
                    reject(error as Error)
                }
            },
        })
        if (!working) void work()
    })
}

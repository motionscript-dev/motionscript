import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/** Downloads at once: enough to be quick, few enough to be polite. */
const AT_ONCE = 8

const sum = (bytes) => createHash("sha256").update(bytes).digest("hex")

/**
 * Downloads kept in `.cache/` and held to the checksums of `sources.lock.json`. With `update` a file that differs is
 * taken and the lock rewritten; without `locked` nothing is checked or recorded.
 */
export function createSources({ packageDir, locked, update }) {
  const cacheDir = join(packageDir, ".cache")
  const lockPath = join(packageDir, "sources.lock.json")
  const lock = existsSync(lockPath) ? JSON.parse(readFileSync(lockPath, "utf8")) : { files: {} }
  const used = {}
  mkdirSync(cacheDir, { recursive: true })

  const fresh = (name) => {
    const path = join(cacheDir, name)
    if (!existsSync(path)) return false
    return !locked || update || !lock.files[name] || sum(readFileSync(path)) === lock.files[name].sha256
  }
  const download = async ([name, url]) => {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${url} → HTTP ${response.status}`)
    writeFileSync(join(cacheDir, name), Buffer.from(await response.arrayBuffer()))
  }

  return {
    /** Brings every `[name, url]` the cache does not hold as pinned. */
    async fetch(files) {
      const waiting = files.filter(([name]) => !fresh(name))
      if (waiting.length > 0) console.log(`fetching ${waiting.length} files`)
      await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        for (let next = waiting.shift(); next; next = waiting.shift()) await download(next)
      }))
    },
    read(name, url) {
      const bytes = readFileSync(join(cacheDir, name))
      if (!locked) return bytes
      const sha256 = sum(bytes)
      const wanted = lock.files[name]
      if (!update && wanted?.sha256 !== sha256) {
        throw new Error(wanted ? `${url} is not the file sources.lock.json pins. Rerun with --update-lock to take it.` : `${name} is not in sources.lock.json. Rerun with --update-lock to add it.`)
      }
      used[name] = { url, sha256, bytes: bytes.length }
      return bytes
    },
    save() {
      if (locked && update) writeFileSync(lockPath, `${JSON.stringify({ files: used }, null, 2)}\n`)
    },
  }
}

/** Writes PMTiles v3 archives (https://github.com/protomaps/PMTiles): a whole tile set in one file. */
import { createHash } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { open, rename, rm } from "node:fs/promises"
import { pipeline } from "node:stream/promises"
import { gzipSync } from "node:zlib"

export const TILE_TYPE = { mvt: 1, png: 2 }
export const COMPRESSION = { none: 1, gzip: 2 }

const HEADER = 127
/** Readers fetch this much first and expect the root directory in it. */
const HEAD = 16384

function varints(values) {
  const out = []
  for (let value of values) {
    while (value >= 0x80) {
      out.push((value % 128) | 0x80)
      value = Math.floor(value / 128)
    }
    out.push(value)
  }
  return Buffer.from(out)
}

/** Entries of `{ tileId, offset, length, runLength }`, in order of `tileId`, as the format packs them. */
export function packDirectory(entries) {
  const ids = entries.map((e, i) => e.tileId - (i === 0 ? 0 : entries[i - 1].tileId))
  const offsets = entries.map((e, i) => (i > 0 && e.offset === entries[i - 1].offset + entries[i - 1].length ? 0 : e.offset + 1))
  return gzipSync(Buffer.concat([varints([entries.length]), varints(ids), varints(entries.map((e) => e.runLength)), varints(entries.map((e) => e.length)), varints(offsets)]))
}

/** The root directory, and the leaves it points to when the entries do not fit in it. */
export function packDirectories(entries, room = HEAD - HEADER) {
  const root = packDirectory(entries)
  if (root.length <= room) return { root, leaves: Buffer.alloc(0) }
  for (let size = 4096; ; size *= 2) {
    const leaves = []
    const pointers = []
    let offset = 0
    for (let i = 0; i < entries.length; i += size) {
      const leaf = packDirectory(entries.slice(i, i + size))
      pointers.push({ tileId: entries[i].tileId, offset, length: leaf.length, runLength: 0 })
      leaves.push(leaf)
      offset += leaf.length
    }
    const packed = packDirectory(pointers)
    if (packed.length <= room) return { root: packed, leaves: Buffer.concat(leaves) }
  }
}

function header({ root, metadata, leaves, dataLength, entries, addressed, contents, type, compression, zooms, bounds }) {
  const out = Buffer.alloc(HEADER)
  const u64 = (value, at) => out.writeBigUInt64LE(BigInt(value), at)
  const degrees = (value, at) => out.writeInt32LE(Math.round(value * 1e7), at)
  out.write("PMTiles", 0, "latin1")
  out[7] = 3
  const metadataAt = HEADER + root.length
  const leavesAt = metadataAt + metadata.length
  const dataAt = leavesAt + leaves.length
  ;[HEADER, root.length, metadataAt, metadata.length, leavesAt, leaves.length, dataAt, dataLength, addressed, entries, contents].forEach((value, i) => u64(value, 8 + i * 8))
  out[96] = 1 // clustered: tile data lies in order of tile id
  out[97] = COMPRESSION.gzip
  out[98] = compression
  out[99] = type
  out[100] = zooms[0]
  out[101] = zooms[1]
  bounds.forEach((value, i) => degrees(value, 102 + i * 4))
  out[118] = zooms[0]
  degrees((bounds[0] + bounds[2]) / 2, 119)
  degrees((bounds[1] + bounds[3]) / 2, 123)
  return out
}

/** Writes `file` tile by tile, in order of tile id; equal tiles (open sea) are stored once. Nothing stands at `file` until `finish`. */
export class PmtilesWriter {
  #entries = []
  #known = new Map()
  #length = 0
  #addressed = 0
  #data = null

  constructor(file) {
    this.file = file
    this.part = `${file}.tiles.part`
  }

  async add(tileId, bytes) {
    const last = this.#entries.at(-1)
    if (last && tileId < last.tileId + last.runLength) throw new Error("tiles must be added in order of their id")
    this.#data ??= await open(this.part, "w")
    this.#addressed++
    const key = createHash("sha256").update(bytes).digest("base64")
    let place = this.#known.get(key)
    if (!place) {
      place = { offset: this.#length, length: bytes.length }
      this.#known.set(key, place)
      await this.#data.write(bytes, 0, bytes.length, place.offset)
      this.#length += bytes.length
    }
    if (last && last.offset === place.offset && last.tileId + last.runLength === tileId) last.runLength++
    else this.#entries.push({ tileId, ...place, runLength: 1 })
  }

  /** @returns the archive's size in bytes */
  async finish({ type, compression, zooms, bounds, metadata = {} }) {
    if (!this.#data) throw new Error("an archive of no tiles")
    await this.#data.close()
    this.#data = null
    const { root, leaves } = packDirectories(this.#entries)
    const packed = gzipSync(JSON.stringify(metadata))
    const head = header({
      root, leaves, metadata: packed, dataLength: this.#length, entries: this.#entries.length, addressed: this.#addressed, contents: this.#known.size,
      type, compression, zooms, bounds,
    })
    const whole = `${this.file}.part`
    const out = createWriteStream(whole)
    for (const bytes of [head, root, packed, leaves]) out.write(bytes)
    await pipeline(createReadStream(this.part), out)
    await rename(whole, this.file)
    await rm(this.part)
    return head.length + root.length + packed.length + leaves.length + this.#length
  }

  async abandon() {
    await this.#data?.close()
    this.#data = null
    await Promise.all([rm(this.part, { force: true }), rm(`${this.file}.part`, { force: true })])
  }
}

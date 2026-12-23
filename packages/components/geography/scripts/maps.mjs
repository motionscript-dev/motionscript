/**
 * Cuts the tiles `geoMap` and `geoMap3d` read for one part of the world out of the public sets, into two files to put
 * on Cloudflare R2 (or in a project's `public/geo/`):
 *
 *   node scripts/maps.mjs --center "-71.064,42.3555" --span 40 --out boston
 *
 *   --center lon,lat --span km   the area, or --bbox west,south,east,north
 *   --out dir                    where map.pmtiles, terrain.pmtiles and maps.json go
 *   --map url|none               streets, water, parks and buildings (default: the newest Protomaps build)
 *   --terrain url|none           elevation, as Terrarium PNG (default: AWS Terrain Tiles)
 *   --map-zoom 15 --terrain-zoom 13   the deepest zoom of each
 *   --around 3                   tiles kept past the area at every zoom, for a camera flying in
 *   --dry-run                    count the tiles and stop
 *
 * A source is a `.pmtiles` archive, a `{z}/{x}/{y}` template or a TileJSON. Run `pnpm build` first.
 */
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { gzipSync } from "node:zlib"

import { boxAround, tilesOf } from "./lib/area.mjs"
import { COMPRESSION, PmtilesWriter, TILE_TYPE } from "./lib/pmtiles.mjs"

const BUILDS = "https://build-metadata.protomaps.dev/builds.json"
const TERRARIUM = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
/** Past this, copying the whole set is quicker than asking for it tile by tile. */
const MOST_TILES = 150_000
const BATCH = 64

// A longitude west of Greenwich is not an option: `--center -71,42` is read as `--center=-71,42`.
const argv = process.argv.slice(2).reduce((out, arg) => {
  if (/^-\d/.test(arg) && /^--[\w-]+$/.test(out.at(-1) ?? "")) out.push(`${out.pop()}=${arg}`)
  else out.push(arg)
  return out
}, [])

const { values: args } = parseArgs({
  args: argv,
  options: {
    center: { type: "string" },
    span: { type: "string", default: "40" },
    bbox: { type: "string" },
    out: { type: "string" },
    map: { type: "string" },
    terrain: { type: "string", default: TERRARIUM },
    "map-zoom": { type: "string", default: "15" },
    "terrain-zoom": { type: "string", default: "13" },
    around: { type: "string", default: "3" },
    "dry-run": { type: "boolean", default: false },
  },
})

function fail(message) {
  console.error(message)
  process.exit(1)
}

function numbers(name, count) {
  const list = (args[name] ?? "").split(",").map(Number)
  if (list.length !== count || !list.every(Number.isFinite)) fail(`--${name} takes ${count === 1 ? "a number" : `${count} numbers with commas between them`}`)
  return list
}

if (!args.center && !args.bbox) fail("Say where: --center <longitude>,<latitude> --span <km>, or --bbox <west>,<south>,<east>,<north>")
if (!args.out && !args["dry-run"]) fail("Say where the files go: --out <dir>")
const box = args.bbox ? numbers("bbox", 4) : boxAround(numbers("center", 2), numbers("span", 1)[0])
if (box[0] >= box[2] || box[1] >= box[3]) fail("--bbox is west,south,east,north")
const [around] = numbers("around", 1)

const { geoTileSource, tileId } = await import("../dist/map/index.js").catch(() => fail("Run `pnpm build` in packages/components/geography first."))

async function newestBuild() {
  const response = await fetch(BUILDS)
  if (!response.ok) fail(`${BUILDS} → HTTP ${response.status}; name a source with --map`)
  const key = (await response.json()).map((build) => build.key).sort().at(-1)
  return `https://build.protomaps.com/${key}`
}

async function patiently(ask) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await ask()
    } catch (error) {
      if (attempt === 3) throw error
      await new Promise((resolve) => setTimeout(resolve, 500 * 4 ** attempt))
    }
  }
}

const sets = [
  {
    kind: "map",
    source: args.map ?? (await newestBuild()),
    zoom: numbers("map-zoom", 1)[0],
    pack: gzipSync,
    as: { type: TILE_TYPE.mvt, compression: COMPRESSION.gzip, metadata: { attribution: "© OpenStreetMap contributors" } },
  },
  {
    kind: "terrain",
    source: args.terrain,
    zoom: numbers("terrain-zoom", 1)[0],
    pack: (bytes) => bytes,
    as: { type: TILE_TYPE.png, compression: COMPRESSION.none, metadata: { attribution: "AWS Terrain Tiles", encoding: "terrarium" } },
  },
].filter(({ source }) => source !== "none")

if (args.out) await mkdir(args.out, { recursive: true })
const written = {}
for (const { kind, source, zoom, pack, as } of sets) {
  const tiles = tilesOf(box, [0, zoom], around)
    .map((t) => ({ ...t, id: tileId(t.z, t.x, t.y) }))
    .sort((a, b) => a.id - b.id)
  console.log(`${kind}: ${tiles.length} tiles to zoom ${zoom} from ${source}`)
  if (args["dry-run"]) continue
  if (tiles.length > MOST_TILES) fail(`That is over ${MOST_TILES} tiles. Copy the whole archive instead (see the docs), or lower --${kind}-zoom.`)
  const from = geoTileSource(source)
  const writer = new PmtilesWriter(join(args.out, `${kind}.pmtiles`))
  let deepest = 0
  try {
    for (let i = 0; i < tiles.length; i += BATCH) {
      const batch = tiles.slice(i, i + BATCH)
      const found = await Promise.all(batch.map((t) => patiently(() => from.tile(t.z, t.x, t.y))))
      for (const [k, bytes] of found.entries()) {
        if (!bytes?.length) continue
        await writer.add(batch[k].id, pack(bytes))
        deepest = Math.max(deepest, batch[k].z)
      }
      if (process.stdout.isTTY) process.stdout.write(`\r  ${Math.round(((i + batch.length) / tiles.length) * 100)}%`)
    }
    const size = await writer.finish({ ...as, zooms: [0, deepest], bounds: box })
    written[kind] = `${kind}.pmtiles`
    console.log(`${process.stdout.isTTY ? "\r" : ""}  ${writer.file}: ${(size / 1e6).toFixed(1)} MB`)
  } catch (error) {
    await writer.abandon()
    throw error
  }
}

if (Object.keys(written).length > 0) {
  await writeFile(join(args.out, "maps.json"), `${JSON.stringify(written, null, 2)}\n`)
  console.log(`\nFor a project of its own, copy the folder's files into public/geo/. To host them, upload them and give maps.json their URLs.`)
}

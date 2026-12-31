/**
 * Builds `data/v1/`, one file a molecule and an index of them, from the Protein Data Bank:
 *
 *   node scripts/generate.mjs [--update-lock]
 *   node scripts/generate.mjs --only 1ABC,2XYZ --compounds VIT --out ../upload
 *
 * The first writes the package's own data, everything `src/data/catalogue.ts` lists. The second converts any entries
 * into a folder to put on a server of your own. Reading and writing the files is the package's own code, so build it first.
 *
 * The Protein Data Bank corrects its files in place, so a download can stop matching `sources.lock.json`. That is
 * refused, and `--update-lock` takes the new one.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { gunzipSync } from "node:zlib"

import { createSources } from "./lib/sources.mjs"

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..")
const built = join(packageDir, "dist", "unstable.js")
if (!existsSync(built)) {
  console.error("dist/ is missing. Run `pnpm --filter @motionscript/biology build` first.")
  process.exit(1)
}
const {
  BIO_DATA_FORMAT, COMPOUNDS, HYDROGEN, STRUCTURES, encodeCompound, encodeStructure, layFlat, placed, placedPositions, placePoint, readMolecule, traced, turnedLike,
} = await import(new URL("../dist/unstable.js", import.meta.url))

/** Atoms past which a structure is kept as its trace unless the catalogue says. */
const MOST_ATOMS = 60_000
/** Copies from which a structure stands as its file has it: a virus has no flat side. */
const ROUND = 12

const option = (name) => {
  const i = process.argv.indexOf(`--${name}`)
  return i < 0 ? null : (process.argv[i + 1] ?? "")
}
const list = (text) => (text ?? "").split(",").map((id) => id.trim().toUpperCase()).filter(Boolean)
const only = option("only") !== null || option("compounds") !== null
const outRoot = option("out") ? resolve(option("out")) : join(packageDir, "data")
if (only && !option("out")) {
  console.error("--only and --compounds need --out: the package's own data is the catalogue's.")
  process.exit(1)
}

const structures = only ? list(option("only")).map((id) => ({ id, names: [] })) : STRUCTURES
const compounds = only ? list(option("compounds")).map((id) => ({ id, names: [] })) : COMPOUNDS
const sources = createSources({ packageDir, locked: !only, update: process.argv.includes("--update-lock") })

const outDir = join(outRoot, `v${BIO_DATA_FORMAT}`)
if (!only) rmSync(outDir, { recursive: true, force: true })
for (const kind of ["structures", "compounds"]) mkdirSync(join(outDir, kind), { recursive: true })
const write = (key, value) => writeFileSync(join(outDir, `${key}.json`), `${JSON.stringify(value)}\n`)
const reach = (positions) => {
  let far = 0
  for (let i = 0; i < positions.length; i += 3) far = Math.max(far, Math.hypot(positions[i], positions[i + 1], positions[i + 2]))
  return Number(far.toFixed(2))
}

const structureFile = (id) => [`${id}.cif.gz`, `https://files.rcsb.org/download/${id}.cif.gz`]
const compoundFile = (id) => [`${id}.ligand.cif`, `https://files.rcsb.org/ligands/download/${id}.cif`]
await sources.fetch([...structures.map(({ id }) => structureFile(id)), ...compounds.map(({ id }) => compoundFile(id))])

const made = new Map()
const index = { structures: [], compounds: [] }
const aliases = (entry) => (entry.names.length > 1 ? { aliases: entry.names.slice(1) } : {})

for (const entry of structures) {
  const text = gunzipSync(sources.read(...structureFile(entry.id))).toString("utf8")
  let { structure } = readMolecule(text, entry.id)
  const copies = structure.copies.length / 12
  if (entry.trace || structure.elements.length > MOST_ATOMS) structure = traced(structure)
  const like = entry.like && made.get(entry.like)
  if (like) structure = turnedLike(structure, like)
  else if (copies < ROUND) structure = placed(structure, layFlat(placedPositions(structure)))
  made.set(entry.id, structure)
  write(`structures/${entry.id}`, encodeStructure(structure))
  index.structures.push({ id: entry.id, name: entry.names[0] ?? entry.id, ...aliases(entry), title: structure.title, radius: reach(placedPositions(structure)), copies: structure.copies.length / 12 })
  console.log(`${entry.id}  ${structure.detail.padEnd(5)}  ${String(structure.elements.length).padStart(6)} atoms × ${structure.copies.length / 12}  ${structure.chains.length} chains  ${structure.title.slice(0, 70)}`)
}

for (const entry of compounds) {
  const text = sources.read(...compoundFile(entry.id)).toString("utf8")
  let { compound } = readMolecule(text, entry.id)
  const heavy = [...compound.positions].filter((_, i) => compound.elements[Math.floor(i / 3)] !== HYDROGEN)
  const flat = layFlat(heavy.length >= 9 ? heavy : compound.positions)
  const positions = new Float32Array(compound.positions.length)
  for (let i = 0; i < positions.length; i += 3) placePoint(flat, 0, compound.positions, i, positions, i)
  compound = { ...compound, positions }
  write(`compounds/${entry.id}`, encodeCompound(compound))
  index.compounds.push({ id: entry.id, name: entry.names[0] ?? compound.name.toLowerCase(), ...aliases(entry), formula: compound.formula, radius: reach(positions) })
  console.log(`${entry.id.padEnd(4)}  ${compound.formula.padEnd(18)} ${(entry.names[0] ?? "").padEnd(24)} ${compound.name.slice(0, 70)}`)
}

for (const kind of ["structures", "compounds"]) write(`${kind}/index`, index[kind])
sources.save()
console.log(`${index.structures.length} structures and ${index.compounds.length} compounds in ${outDir}`)

/**
 * Checks `data/v1/` before it is packed: every molecule the catalogue names is there, the index lists exactly the
 * files, and the package's own code reads each one into something to draw.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const MAX_FILE_BYTES = 1.5 * 1024 * 1024
const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..")
if (!existsSync(join(packageDir, "dist", "unstable.js"))) {
  console.error("dist/ is missing. Run `pnpm --filter @motionscript/biology build` first.")
  process.exit(1)
}
const { BIO_DATA_FORMAT, COMPOUNDS, STRUCTURES, modelOf, readMolecule, compoundModel } = await import(new URL("../dist/unstable.js", import.meta.url))
const dir = join(packageDir, "data", `v${BIO_DATA_FORMAT}`)

const failures = []
const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"))
if (index.format !== BIO_DATA_FORMAT) failures.push(`index.json is format ${index.format}, expected ${BIO_DATA_FORMAT}`)

for (const [kind, catalogue] of [["structures", STRUCTURES], ["compounds", COMPOUNDS]]) {
  const files = readdirSync(join(dir, kind)).map((file) => file.replace(/\.json$/, "")).sort()
  const listed = index[kind].map(({ id }) => id).sort()
  const named = catalogue.map(({ id }) => id).sort()
  if (files.join() !== listed.join()) failures.push(`index.json lists other ${kind} than there are files`)
  if (files.join() !== named.join()) failures.push(`the catalogue names other ${kind} than there are files: run \`generate\``)
  for (const id of files) {
    const path = join(dir, kind, `${id}.json`)
    if (statSync(path).size > MAX_FILE_BYTES) failures.push(`${id}.json is over ${MAX_FILE_BYTES} bytes`)
    try {
      const { structure, compound } = readMolecule(readFileSync(path, "utf8"), id)
      const drawn = kind === "structures" ? modelOf(structure, null, []).balls : compoundModel(compound, null).atoms
      if (!(drawn > 0)) failures.push(`${id} has nothing to draw`)
    } catch (error) {
      failures.push(`${id}: ${error.message}`)
    }
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"))
  process.exit(1)
}
console.log(`${index.structures.length} structures and ${index.compounds.length} compounds are good`)

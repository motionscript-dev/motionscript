/**
 * Bundles MathJax into the Node build: `dist/tex/mathjax.js`, as `tsc` wrote it,
 * becomes one self-contained file, so installing the package does not install
 * MathJax (~85 MB, of which typesetting reads ~2 MB). Runs after the browser
 * build, which bundles from the same unbundled file.
 */

import { build } from "esbuild"
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..")
const file = join(packageDir, "dist", "tex", "mathjax.js")

// `tsc` skips an up-to-date file, which leaves the bundle from the last build.
if (!/from ['"]@mathjax\//.test(readFileSync(file, "utf8"))) process.exit(0)

const { metafile } = await build({
  absWorkingDir: packageDir,
  entryPoints: [file],
  outfile: file,
  allowOverwrite: true,
  bundle: true,
  format: "esm",
  // Neither Node's nor a browser's: the file runs in both, and picks its
  // MathJax adaptor at run time.
  platform: "neutral",
  mainFields: ["module", "main"],
  target: "es2022",
  minify: true,
  logLevel: "warning",
  metafile: true,
})
// `tsc`'s map describes the file before bundling.
rmSync(`${file}.map`, { force: true })

/** The package a bundled file belongs to: the nearest package.json with a name. */
function owningPackage(input) {
  for (let dir = dirname(input); dir !== dirname(dir); dir = dirname(dir)) {
    const manifest = join(dir, "package.json")
    if (!existsSync(manifest)) continue
    const found = JSON.parse(readFileSync(manifest, "utf8"))
    if (found.name) return { dir, ...found }
  }
  return null
}

const bundled = new Map()
for (const input of Object.keys(metafile.inputs)) {
  const owner = owningPackage(resolve(packageDir, input))
  if (!owner || owner.name.startsWith("@motionscript/")) continue
  bundled.set(`${owner.name}@${owner.version}`, owner)
}

// Bundling copies each dependency into dist/, so its licence travels too.
const sections = [...bundled.keys()].sort().map((key) => {
  const { dir, name, version, license } = bundled.get(key)
  const texts = readdirSync(dir)
    .filter((entry) => /^(licen[cs]e|copying|notice)([.-].*)?$/i.test(entry))
    .sort()
    .map((entry) => readFileSync(join(dir, entry), "utf8").trim())
  const body = texts.length > 0 ? texts.join("\n\n") : `${license} (no licence file in the package)`
  return `${name} ${version}\nLicense: ${license}\n\n${body}\n`
})
writeFileSync(
  join(packageDir, "dist", "tex", "THIRD_PARTY_LICENSES.txt"),
  `Third-party software bundled into dist/tex/mathjax.js.\n\n${sections.join(`\n${"-".repeat(78)}\n\n`)}`
)

console.log(`[node] MathJax bundled into dist/tex/mathjax.js: ${sections.length} packages`)

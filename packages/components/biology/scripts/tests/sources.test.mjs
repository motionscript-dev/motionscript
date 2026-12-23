import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { createSources } from "../lib/sources.mjs"

const sha256 = (text) => createHash("sha256").update(text).digest("hex")

function packageWith(cached, lock) {
  const packageDir = mkdtempSync(join(tmpdir(), "bio-sources-"))
  mkdirSync(join(packageDir, ".cache"))
  for (const [name, text] of Object.entries(cached)) writeFileSync(join(packageDir, ".cache", name), text)
  if (lock) writeFileSync(join(packageDir, "sources.lock.json"), JSON.stringify({ files: lock }))
  return packageDir
}

test("a pinned file is read from the cache without a download", async () => {
  const packageDir = packageWith({ "A.cif": "one" }, { "A.cif": { sha256: sha256("one") } })
  const sources = createSources({ packageDir, locked: true, update: false })
  await sources.fetch([["A.cif", "https://127.0.0.1:9/never"]])
  assert.equal(sources.read("A.cif", "url").toString(), "one")
})

test("a file that is not the pinned one is refused, and taken by an update", () => {
  const packageDir = packageWith({ "A.cif": "two" }, { "A.cif": { sha256: sha256("one") } })
  assert.throws(() => createSources({ packageDir, locked: true, update: false }).read("A.cif", "url"), /--update-lock/)
  const updating = createSources({ packageDir, locked: true, update: true })
  updating.read("A.cif", "url")
  updating.save()
  assert.equal(JSON.parse(readFileSync(join(packageDir, "sources.lock.json"), "utf8")).files["A.cif"].sha256, sha256("two"))
})

test("a folder of one's own needs no lock", () => {
  const packageDir = packageWith({ "B.cif": "three" })
  assert.equal(createSources({ packageDir, locked: false, update: false }).read("B.cif", "url").toString(), "three")
})

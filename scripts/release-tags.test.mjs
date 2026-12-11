import assert from "node:assert/strict"
import { test } from "node:test"
import { distTagOf, parseTag } from "./release-tags.mjs"

test("a plain version tag is a stable release under latest", () => {
  assert.deepEqual(parseTag("v1.7.0"), { version: "1.7.0", prerelease: false, distTag: "latest" })
})

test("an -alpha.N tag is a prerelease under alpha", () => {
  assert.deepEqual(parseTag("v1.7.0-alpha.3"), { version: "1.7.0-alpha.3", prerelease: true, distTag: "alpha" })
})

test("other prerelease labels and other shapes release nothing", () => {
  for (const tag of ["v1.7.0-rc.1", "v1.7.0-beta.0", "v1.7.0-alpha", "1.7.0", "v1.7", "v1.7.0;rm -rf /", "", undefined]) {
    assert.ok(parseTag(tag).error, `${tag} should be refused`)
  }
})

test("the dist-tag follows the version", () => {
  assert.equal(distTagOf("1.7.0"), "latest")
  assert.equal(distTagOf("1.7.0-alpha.0"), "alpha")
})

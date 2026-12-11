/**
 * What a release tag means (`scripts/runbooks/release-and-ci.md`): `v1.7.0` is a
 * stable release under npm's `latest`, cut on main; `v1.7.0-alpha.3` a
 * prerelease under `alpha`, cut on any branch. Anything else releases nothing.
 */

const TAG = /^v(\d+\.\d+\.\d+)(?:-([0-9A-Za-z.-]+))?$/

/** `{ version, prerelease, distTag }` for a release tag, or `{ error }`. */
export function parseTag(tag) {
  const match = TAG.exec(tag ?? "")
  if (!match) return { error: `${tag} isn't v<major>.<minor>.<patch>[-alpha.<n>]` }
  const [, base, pre] = match
  if (pre === undefined) return { version: base, prerelease: false, distTag: "latest" }
  if (!/^alpha\.\d+$/.test(pre)) return { error: `${tag}: an engine prerelease is -alpha.<n>; -${pre} releases nothing` }
  return { version: `${base}-${pre}`, prerelease: true, distTag: "alpha" }
}

/** The npm dist-tag a version publishes under. */
export const distTagOf = (version) => (version.includes("-") ? "alpha" : "latest")

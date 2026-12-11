/**
 * Engine releases are tags (`scripts/runbooks/release-and-ci.md`). You cut one,
 * a pushed tag publishes it (the Release workflow), and nothing here pushes:
 *
 *   version alpha   any branch: the pending changesets as the next <x.y.z>-alpha.N
 *   version stable  main, up to date with origin: the next <x.y.z>, out of pre mode
 *                   Both commit `ci: release <version>`, tag it v<version> and print the push.
 *   publish         pnpm build:lib (or CI's build with --prebuilt), then every public
 *                   package not yet on npm at the tree's version, packed by pnpm and
 *                   uploaded by npm under `alpha` or `latest`; tagged locally
 *   github          push those package tags, then the GitHub release of the pushed v<version>
 *   snapshot        the release's documents into core's fixture corpus; committed, for you
 *                   to push or open as a pull request
 *   check <tag>     the Release workflow's guard: the tag names the root version, a stable
 *                   one is on main; writes version and dist-tag to $GITHUB_OUTPUT
 *   retag <x.y.z>   point npm's `latest` back at an earlier stable version (a rollback)
 *
 *   pnpm release version alpha|stable [--dry-run] [--yes]
 *   pnpm release publish github [--dry-run] [--yes] [--ci] [--prebuilt]
 *   pnpm release snapshot | check <tag> | retag <version> [--dry-run] [--yes]
 *
 * Versioning hides every `@motionscript/*` peer range from changesets while it
 * runs: a dependent whose `workspace:^` peer the new version leaves (any
 * prerelease, or a minor at 1.x) is otherwise forced to a major. `--prebuilt`
 * publishes the libraries already built in the tree: the Release workflow
 * unpacks CI's build of this very commit, which `build-sha.txt` names. Each
 * step skips itself when its work is done, so after a failure run it again. It
 * asks before publishing; `--yes` answers for you, `--dry-run` changes nothing,
 * and `--ci` is `--yes` without the sign-in checks (npm signs in through Trusted
 * Publishing, gh through `GH_TOKEN`).
 *
 * Packing with pnpm rewrites `workspace:` ranges to real versions; uploading
 * with npm uses npm's own login, one-time-password prompt and Trusted
 * Publishing, none of which `pnpm publish` passed on reliably.
 */

import { spawn, spawnSync } from "node:child_process"
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { createInterface } from "node:readline/promises"
import { fileURLToPath } from "node:url"
import { distTagOf, parseTag } from "./release-tags.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const STEPS = ["publish", "snapshot", "github"]
const FLAGS = ["--dry-run", "--yes", "--ci", "--prebuilt"]
const CHANNELS = { alpha: { tag: "alpha", pre: true }, stable: { tag: "latest", pre: false } }
const USAGE = "pnpm release version alpha|stable | publish github | snapshot | check <tag> | retag <version>"

const args = process.argv.slice(2)
const ci = args.includes("--ci")
const dryRun = args.includes("--dry-run")
const yes = ci || args.includes("--yes")
const prebuilt = args.includes("--prebuilt")
const named = args.filter((arg) => !arg.startsWith("--"))
const badFlags = args.filter((arg) => arg.startsWith("--") && !FLAGS.includes(arg))

const log = (line) => console.log(`[release] ${line}`)
function fail(message) {
  console.error(`[release] ${message}`)
  process.exit(1)
}

if (badFlags.length) fail(`unknown ${badFlags.join(", ")}: flags are ${FLAGS.join(" ")}.`)

/** Runs a command where the person sees it (and can answer npm's one-time password). */
function run(command, cwd = root) {
  console.log(`\n$ ${command}`)
  return spawnSync(command, { cwd, shell: true, stdio: "inherit" }).status === 0
}

function capture(command) {
  const result = spawnSync(command, { cwd: root, shell: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  return { ok: result.status === 0, out: (result.stdout ?? "").trimEnd(), err: (result.stderr ?? "").trim() }
}

/** `capture`, without blocking, for running several at once; `out` holds stdout and stderr, `stdout` stdout alone. */
function captureAsync(command, cwd = root) {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true, stdio: ["ignore", "pipe", "pipe"] })
    let out = ""
    let stdout = ""
    child.stdout.on("data", (chunk) => {
      out += chunk
      stdout += chunk
    })
    child.stderr.on("data", (chunk) => (out += chunk))
    child.on("close", (code) => resolve({ ok: code === 0, out: out.trimEnd(), stdout: stdout.trimEnd() }))
  })
}

/** Runs `task` over `items`, `limit` at a time. */
async function inPool(items, limit, task) {
  const queue = [...items]
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) await task(queue.shift())
  }))
}

async function confirm(question) {
  if (yes) return true
  if (!process.stdin.isTTY) fail(`${question} needs an answer: run it in a terminal, or pass --yes.`)
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await prompt.question(`[release] ${question} [y/N] `)
  prompt.close()
  return /^y(es)?$/i.test(answer.trim())
}

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"))
const coreVersion = () => readJson(join(root, "packages/core/package.json")).version
const rootVersion = () => readJson(join(root, "package.json")).version

function packageDirs(dir, depth = 0) {
  if (depth > 2) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory() || entry.name === "node_modules" || entry.name.startsWith(".")) return []
    const path = join(dir, entry.name)
    if (!existsSync(join(path, "package.json"))) return packageDirs(path, depth + 1)
    // A package's npm/ holds packages published with it (renderer-native's per-platform addons).
    return existsSync(join(path, "npm")) ? [path, ...packageDirs(join(path, "npm"), depth + 1)] : [path]
  })
}

const publicPackages = () =>
  packageDirs(join(root, "packages"))
    .map((dir) => ({ dir, ...readJson(join(dir, "package.json")) }))
    .filter((pkg) => !pkg.private)
    .sort((a, b) => a.name.localeCompare(b.name))

// A browser build's manifest names the version it was built at, and a prebuilt
// tree was built before the version step bumped it, and a host that fetches a
// version by its manifest finds the previous one.
function stampBrowserManifests(pkgs) {
  for (const pkg of pkgs) {
    const path = join(pkg.dir, "dist/browser/manifest.json")
    if (!existsSync(path)) continue
    const manifest = readJson(path)
    if (manifest.name !== pkg.name) fail(`${path} names ${manifest.name}, not ${pkg.name}.`)
    if (manifest.version !== pkg.version) writeFileSync(path, `${JSON.stringify({ ...manifest, version: pkg.version }, null, 2)}\n`)
  }
}

const tagOf = (name, version) => `${name}@${version}`
// npm's answers for this run: nothing else publishes while it runs, and what
// it publishes it records here.
const npmState = new Map()
function onNpm(name, version) {
  const key = tagOf(name, version)
  if (!npmState.has(key)) npmState.set(key, capture(`npm view ${key} version`).out === version)
  return npmState.get(key)
}
async function askNpm(version) {
  await Promise.all(publicPackages().map(async ({ name }) => {
    const key = tagOf(name, version)
    // stdout alone: npm warns on stderr (CI's setup-node writes an `always-auth` it no longer knows).
    if (!npmState.has(key)) npmState.set(key, (await captureAsync(`npm view ${key} version`)).stdout === version)
  }))
}
const missingFromNpm = (version) => publicPackages().filter((pkg) => !onNpm(pkg.name, version))
const fixtureDir = (version) => `packages/core/test/fixtures/documents/${version}`
const tagExists = (tag) =>
  capture(`git rev-parse -q --verify "refs/tags/${tag}"`).ok || capture(`git ls-remote --exit-code --tags origin "refs/tags/${tag}"`).ok

// ── check and retag: no versioning, no build ──────────────────────────

function check(tag) {
  const parsed = parseTag(tag)
  if (parsed.error) fail(parsed.error)
  const sha = capture("git rev-parse HEAD").out
  for (const [where, version] of [["package.json", rootVersion()], ["packages/core/package.json", coreVersion()]]) {
    if (version !== parsed.version) fail(`${tag} names ${parsed.version}, but ${where} at ${sha.slice(0, 8)} says ${version}: cut releases with pnpm release version`)
  }
  if (!parsed.prerelease) {
    if (!capture("git fetch --quiet --no-tags origin main").ok) fail("couldn't fetch origin main.")
    if (!capture(`git merge-base --is-ancestor ${sha} origin/main`).ok) fail(`${tag} (${sha.slice(0, 8)}) isn't on main; stable versions are released only from main.`)
  }
  log(`${tag}: ${parsed.version} publishes under "${parsed.distTag}" from ${sha.slice(0, 8)}`)
  const output = `version=${parsed.version}\ndist-tag=${parsed.distTag}\nprerelease=${parsed.prerelease}\nsha=${sha}\n`
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, output)
  else process.stdout.write(output)
}

async function retag(version) {
  const parsed = parseTag(`v${version}`)
  if (parsed.error || parsed.prerelease) fail(`retag takes a stable version (x.y.z), not ${version}.`)
  await askNpm(version)
  const missing = missingFromNpm(version)
  if (missing.length) fail(`${missing.map((pkg) => pkg.name).join(", ")} aren't on npm at ${version}; retag points latest only at a published version.`)
  const pkgs = publicPackages()
  if (dryRun) return log(`dry run: would point "latest" at ${version} for ${pkgs.length} packages`)
  if (!ci && !capture("npm whoami").ok) fail("npm isn't signed in: run `npm login`.")
  if (!(await confirm(`Point "latest" at ${version} for ${pkgs.length} packages? New installs get ${version} until the next release.`))) fail("stopped.")
  const failed = pkgs.filter((pkg) => !run(`npm dist-tag add ${tagOf(pkg.name, version)} latest`))
  if (failed.length) fail(`${failed.map((pkg) => pkg.name).join(", ")} kept their "latest"; run it again for them.`)
  log(`"latest" is ${version} for every package. Deprecate the bad version too: npm deprecate @motionscript/<name>@<bad> "<why>"`)
}

if (named[0] === "check") {
  check(named[1])
  process.exit(0)
}
if (named[0] === "retag") {
  await retag(named[1] ?? "")
  process.exit(0)
}

// ── Pre mode, with the peers hidden ───────────────────────────────────

const PRE = join(root, ".changeset/pre.json")
const preMode = () => (existsSync(PRE) ? readJson(PRE).mode : null)

/** Puts the repo in the channel's mode: alpha in pre mode, stable out of it. */
function enterChannelMode(channel) {
  const mode = preMode()
  if (channel.pre && mode !== "pre") {
    if (mode === "exit") fail('pre.json is mid-exit (mode "exit"); finish or undo that stable release first.')
    return capture(`pnpm exec changeset pre enter ${channel.tag}`)
  }
  if (!channel.pre && mode === "pre") return capture("pnpm exec changeset pre exit")
  return { ok: true }
}

/** Runs `task` with every `@motionscript/*` peer range removed, then restores each manifest, keeping only a new version. */
function withPeersHidden(task) {
  const manifests = capture('git ls-files -- "package.json" "**/package.json"').out.split(/\r?\n/).filter(Boolean)
  const saved = new Map()
  for (const file of manifests) {
    const path = join(root, file)
    const text = readFileSync(path, "utf8")
    const json = JSON.parse(text)
    const peers = Object.keys(json.peerDependencies ?? {}).filter((name) => name.startsWith("@motionscript/"))
    if (!peers.length) continue
    saved.set(path, text)
    for (const name of peers) delete json.peerDependencies[name]
    const eol = text.includes("\r\n") ? "\r\n" : "\n"
    writeFileSync(path, JSON.stringify(json, null, 2).replace(/\n/g, eol) + eol)
  }
  try {
    return task()
  } finally {
    for (const [path, original] of saved) {
      const version = readJson(path).version
      writeFileSync(path, original.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`))
    }
  }
}

/** What `changeset version` would release in this channel: the version, or null with nothing pending. */
function pendingRelease(channel) {
  // `changeset status` errors when packages differ from baseBranch and nothing is pending, as right after a release
  // commit. Pre mode keeps the changesets it released, listing them in pre.json; leaving pre mode releases them again.
  const released = channel.pre && preMode() === "pre" ? new Set(readJson(PRE).changesets) : new Set()
  const ids = readdirSync(join(root, ".changeset")).filter((file) => file.endsWith(".md") && file !== "README.md")
  if (!ids.some((file) => !released.has(file.slice(0, -3)))) return null
  const saved = existsSync(PRE) ? readFileSync(PRE, "utf8") : null
  const dir = mkdtempSync(join(tmpdir(), "ms-release-"))
  try {
    const switched = enterChannelMode(channel)
    if (!switched.ok) fail(`switching changesets' pre mode failed:\n${switched.err || switched.out}`)
    const out = join(dir, "status.json")
    // status diffs against baseBranch, which a checkout may have only as origin/<base>.
    const base = readJson(join(root, ".changeset/config.json")).baseBranch
    if (!capture(`git rev-parse --verify -q refs/heads/${base}`).ok) capture(`git branch ${base} origin/${base}`)
    const status = withPeersHidden(() => capture(`pnpm exec changeset status --output="${out}"`))
    if (!status.ok) fail(`changeset status failed:\n${status.err || status.out}`)
    const { changesets, releases } = readJson(out)
    const bumped = releases.filter((release) => release.newVersion !== release.oldVersion)
    if (!bumped.length) return null
    return { version: bumped[0].newVersion, changesets: changesets.length, major: bumped.some((release) => release.type === "major") }
  } finally {
    if (saved === null) rmSync(PRE, { force: true })
    else writeFileSync(PRE, saved)
    rmSync(dir, { recursive: true, force: true })
  }
}

// ── version: cut a release tag ────────────────────────────────────────

async function versionCommand(which) {
  const channel = CHANNELS[which]
  if (!channel) fail(`usage: pnpm release version alpha|stable (got ${which ?? "nothing"}).`)
  const problems = []
  const branch = capture("git branch --show-current").out
  if (!branch) fail("check out a branch first (HEAD is detached).")
  const dirty = capture("git status --porcelain").out
  if (dirty) problems.push(`the tree has uncommitted changes (the release commit would take them):\n${dirty}`)
  if (!capture("git fetch --quiet --tags origin").ok) problems.push("couldn't fetch origin.")
  if (!channel.pre) {
    if (branch !== "main") problems.push(`stable versions are cut on main, not ${branch}.`)
    else {
      const head = capture("git rev-parse HEAD").out
      const remote = capture("git rev-parse origin/main").out
      if (head !== remote) problems.push(`main isn't origin/main (${head.slice(0, 8)} vs ${remote.slice(0, 8)}): pull or push first, so the tag names a commit origin has.`)
    }
  } else if (capture(`git rev-parse -q --verify "refs/remotes/origin/${branch}"`).ok) {
    const behind = Number(capture(`git rev-list --count HEAD..origin/${branch}`).out)
    if (behind > 0) problems.push(`${branch} is ${behind} commit(s) behind origin/${branch}: git pull first.`)
  }

  const pending = pendingRelease(channel)
  if (!pending) fail(`nothing to release: no pending changesets for ${which === "alpha" ? "an alpha" : "a stable version"}. Add one with pnpm exec changeset.`)
  const { version } = pending
  const tag = `v${version}`
  if (pending.major) problems.push(`a pending changeset is a major bump, so this releases ${version}. Make it minor if that isn't meant.`)
  if (version.includes("-") !== channel.pre) problems.push(`${which} releases ${channel.pre ? "prereleases" : "stable versions"}, but changesets gives ${version}.`)
  if (tagExists(tag)) problems.push(`${tag} already exists (another branch cut it?): merge that branch's release commit, or add a changeset so the next version differs.`)
  await askNpm(version)
  if (!missingFromNpm(version).length) problems.push(`${version} is already on npm.`)

  log(`${pending.changesets} pending changeset(s) release ${coreVersion()} → ${version} under "${channel.tag}" from ${branch}`)
  if (problems.length) {
    for (const problem of problems) console.error(`[release] ${dryRun ? "would stop: " : ""}${problem}`)
    if (!dryRun) process.exit(1)
  }
  if (dryRun) {
    log(`dry run: would version, commit "ci: release ${version}", tag ${tag}; nothing changed.`)
    if (problems.length) process.exit(1)
    return
  }

  const switched = enterChannelMode(channel)
  if (!switched.ok) fail(`switching changesets' pre mode failed:\n${switched.err || switched.out}`)
  const versioned = withPeersHidden(() => run("pnpm exec changeset version")) && run("node scripts/sync-root-version.js") && run("pnpm install --no-frozen-lockfile")
  if (!versioned) fail("versioning failed; `git checkout -- . && git clean -fd .changeset` puts the tree back.")
  if (coreVersion() !== version) fail(`changeset version gave ${coreVersion()}, not the ${version} it promised.`)
  if (!run("git add -A") || !run(`git commit -m "ci: release ${version}"`)) fail("committing the release failed.")
  if (!run(`git tag -a ${tag} -m "Motion Script ${version}"`)) fail(`tagging ${tag} failed.`)
  log(`tagged ${tag}. Publish it by pushing both (the Release workflow tests, publishes and writes the GitHub release):\n  git push origin ${branch} ${tag}`)
}

if (named[0] === "version") {
  if (named.length > 2) fail(`version runs alone: ${USAGE}`)
  await versionCommand(named[1])
  process.exit(0)
}

// ── publish, github, snapshot: the tree's version ─────────────────────

const unknown = named.filter((step) => !STEPS.includes(step))
if (!named.length || unknown.length) fail(`${unknown.length ? `unknown ${unknown.join(", ")}. ` : ""}usage: ${USAGE}`)
const steps = STEPS.filter((step) => named.includes(step))

const version = coreVersion()
const prerelease = version.includes("-")
const distTag = distTagOf(version)
const release = `v${version}`
if (prerelease && parseTag(release).error) fail(parseTag(release).error)
if (rootVersion() !== version) fail(`package.json says ${rootVersion()} but core says ${version}: node scripts/sync-root-version.js`)

const problems = []
const dirty = capture("git status --porcelain").out
if (dirty) problems.push(`the tree has uncommitted changes:\n${dirty}`)
await askNpm(version)
const missing = missingFromNpm(version)

if (steps.includes("publish") && missing.length && !ci) {
  const who = capture("npm whoami")
  if (who.ok) log(`npm: signed in as ${who.out}`)
  else problems.push("npm isn't signed in: run `npm login`.")
}
if (prebuilt) {
  const shaFile = join(root, "build-sha.txt")
  const builtFrom = existsSync(shaFile) ? readFileSync(shaFile, "utf8").trim() : null
  const head = capture("git rev-parse HEAD").out
  if (builtFrom !== head) problems.push(`--prebuilt needs a build of HEAD (${head.slice(0, 8)}), but build-sha.txt names ${builtFrom ?? "nothing"}.`)
} else if (steps.includes("publish") && missing.length) {
  const lock = readFileSync(join(root, "packages/renderer/Cargo.lock"), "utf8")
  const pinned = lock.match(/name = "wasm-bindgen"\r?\nversion = "([^"]+)"/)?.[1]
  const installed = capture("wasm-bindgen --version").out.split(" ")[1]
  if (!capture("rustup --version").ok) problems.push("rustup isn't installed: the renderer builds with the toolchain packages/renderer pins.")
  if (installed !== pinned) problems.push(`wasm-bindgen is ${installed ?? "not installed"}, the renderer needs ${pinned}: cargo install wasm-bindgen-cli --version ${pinned} --locked`)
}
if (steps.includes("github") && !capture(`git ls-remote --exit-code --tags origin "refs/tags/${release}"`).ok) {
  problems.push(`${release} isn't on origin: push the tag first (its push runs this in the Release workflow).`)
}
if (!ci && steps.includes("github") && !capture("gh auth status").ok) problems.push("gh isn't signed in: gh auth login")

log(`${version} publishes under the "${distTag}" npm tag`)
log(missing.length ? `${missing.length} package(s) not on npm at ${version}: ${missing.map((pkg) => pkg.name).join(", ")}` : `every package is on npm at ${version}`)

if (problems.length) {
  for (const problem of problems) console.error(`[release] ${dryRun ? "would stop: " : ""}${problem}`)
  if (!dryRun) process.exit(1)
}

let built = prebuilt

async function publishStep() {
  const todo = missingFromNpm(version)
  if (!todo.length) return log(`publish: every package is on npm at ${version}`)
  if (dryRun) return log(`publish: would ${built ? "use the build in the tree" : "build"}, then publish ${todo.length} package(s) at ${version} under "${distTag}"`)
  if ((!built && !run("pnpm build:lib")) || !run("node scripts/sync-notice.mjs")) fail("the build failed; nothing was published.")
  built = true
  stampBrowserManifests(todo)
  if (capture("git status --porcelain").out) fail("the build changed tracked files; commit or fix them, then run pnpm release again.")
  // A platform package's addon is built on its own platform (CI's addon jobs), never by build:lib alone.
  const unbuilt = todo.filter((pkg) => pkg.os && !existsSync(join(pkg.dir, pkg.main ?? "")))
  if (unbuilt.length) fail(`${unbuilt.map((pkg) => pkg.name).join(", ")} lack their prebuilt addon; nothing was published. CI's addon jobs build them.`)
  if (!(await confirm(`Publish ${todo.length} package(s) at ${version} to npm under "${distTag}"? A published version can't be reused.`))) fail("stopped before publishing.")

  // By hand, one at a time, so npm's one-time-password prompt reaches the person.
  // In CI, Trusted Publishing signs a provenance statement for each tarball.
  const provenance = ci ? " --provenance" : ""
  const failed = []
  const publishOne = async (pkg) => {
    const packs = mkdtempSync(join(tmpdir(), "ms-pack-"))
    try {
      const exec = ci ? captureAsync : async (command, cwd) => ({ ok: run(command, cwd), out: "" })
      if (!ci) console.log(`\n== ${pkg.name}@${version} ==`)
      const packed = await exec(`pnpm pack --pack-destination "${packs}"`, pkg.dir)
      const tarball = packed.ok && readdirSync(packs).find((file) => file.endsWith(".tgz"))
      const published = tarball && (await exec(`npm publish "${join(packs, tarball)}" --tag ${distTag} --access public${provenance}`, pkg.dir))
      if (ci) console.log(`\n== ${pkg.name}@${version} ==\n${packed.out}\n${published?.out ?? ""}`)
      if (published?.ok) npmState.set(tagOf(pkg.name, version), true)
      else if (ci) failed.push(pkg.name)
      else fail(`publishing ${pkg.name} failed. The packages before it are published: fix it and run pnpm release publish again for the rest.`)
    } finally {
      rmSync(packs, { recursive: true, force: true })
    }
  }
  // Platform packages first, all of them: a package naming them as optional dependencies must not reach npm before they do.
  await inPool(todo.filter((pkg) => pkg.os), ci ? 4 : 1, publishOne)
  if (failed.length) fail(`publishing ${failed.join(", ")} failed; nothing that depends on them was published. Re-run the Release workflow (or pnpm release publish) for the rest.`)
  await inPool(todo.filter((pkg) => !pkg.os), ci ? 4 : 1, publishOne)
  if (failed.length) fail(`publishing ${failed.join(", ")} failed; the others are on npm. Re-run the Release workflow (or pnpm release publish) for the rest.`)
  for (const pkg of publicPackages()) {
    const tag = tagOf(pkg.name, version)
    if (!capture(`git rev-parse -q --verify "refs/tags/${tag}"`).ok) capture(`git tag -a "${tag}" -m "${tag}"`)
  }
}

async function snapshotStep() {
  const dir = fixtureDir(version)
  if (existsSync(join(root, dir))) return log(`snapshot: ${dir} exists`)
  if (dryRun) return log(`snapshot: would write ${dir} and commit "test: snapshot ${version} documents"`)
  if (missingFromNpm(version).length) fail(`snapshot: ${version} isn't fully on npm yet; publish first.`)
  const branch = capture("git branch --show-current").out
  if (!branch) fail("snapshot: check out a branch first (HEAD is detached).")
  if (!built && !run("pnpm build:lib")) fail("the build failed.")
  if (!run("pnpm --filter @motionscript/e2e exec tsx scripts/snapshot-document-fixtures.ts")) fail("the snapshot failed.")
  // Tested here so CI can treat the snapshot commit as already tested.
  if (!run("pnpm --filter @motionscript/core exec vitest run src/document/tests/fixture-corpus.test.ts")) fail(`the corpus test fails on ${dir}; nothing was committed.`)
  if (!run(`git add ${dir}`) || !run(`git commit -m "test: snapshot ${version} documents"`)) fail("committing the snapshot failed.")
  log(`snapshot committed on ${branch}: push it, or open it as a pull request to main.`)
}

async function githubStep() {
  if (missingFromNpm(version).length) {
    if (dryRun) return log(`github: would push the ${version} package tags, then create the ${release} release`)
    fail(`github: ${version} isn't fully on npm yet; publish first.`)
  }
  const remoteTags = capture("git ls-remote --tags origin").out
  const unpushed = publicPackages()
    .map((pkg) => tagOf(pkg.name, version))
    .filter((tag) => capture(`git rev-parse -q --verify "refs/tags/${tag}"`).ok && !remoteTags.includes(`refs/tags/${tag}`))
  const released = capture(`gh release view ${release}`).ok
  if (!unpushed.length && released) return log(`github: the ${version} tags and the ${release} release are on GitHub`)
  if (dryRun) return log(`github: would push ${unpushed.length} tag(s), then ${released ? `leave ${release} as it is` : `create the ${release} release`}`)

  // Package tags only: a release never pushes a branch.
  if (unpushed.length && !run(`git push origin ${unpushed.map((tag) => `"refs/tags/${tag}"`).join(" ")}`)) fail("pushing the package tags failed.")
  if (released) return
  const changelog = readFileSync(join(root, "packages/core/CHANGELOG.md"), "utf8").replace(/\r\n/g, "\n")
  const start = changelog.indexOf(`## ${version}`)
  if (start < 0) fail(`packages/core/CHANGELOG.md has no "## ${version}" entry for the release notes.`)
  const next = changelog.indexOf("\n## ", start + 3)
  const dir = mkdtempSync(join(tmpdir(), "ms-release-"))
  const notes = join(dir, "notes.md")
  writeFileSync(notes, changelog.slice(start, next < 0 ? undefined : next).trim())
  const created = run(`gh release create ${release} --verify-tag --title ${release} --notes-file "${notes}" ${prerelease ? "--prerelease" : "--latest"}`)
  rmSync(dir, { recursive: true, force: true })
  if (!created) fail(`creating the ${release} release failed; run pnpm release github again.`)
}

const handlers = { publish: publishStep, snapshot: snapshotStep, github: githubStep }
for (const step of steps) await handlers[step]()

if (dryRun) {
  log("dry run: nothing changed.")
  if (problems.length) process.exit(1)
} else if (!missingFromNpm(version).length) log(`${version} is on npm under "${distTag}"; hosts can move their pins to it.`)

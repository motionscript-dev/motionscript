# Release and CI

The two workflows, how a change becomes a published version, and the e2e baseline
they depend on. Files: `.github/workflows/ci.yml` (`CI`), `npm-publish.yml`
(`Release`), `scripts/release.mjs`, `.changeset/`, `scripts/sync-root-version.js`.
Package builds: [build orchestration](./build-orchestration.md). Running the e2e
suite: [`packages/e2e/README.md`](../../packages/e2e/README.md).

## The chain

A release is a tag; nothing publishes on a push or a merge:

```
pnpm release version alpha   (any branch) ─▶ git push origin <branch> v1.7.0-alpha.N ─▶ Release ─▶ npm "alpha", GitHub prerelease
pnpm release version stable  (main)       ─▶ git push origin main v1.7.0           ─▶ Release ─▶ npm "latest", GitHub release
```

`release.mjs version` versions the pending changesets, commits
`ci: release <version>` and tags that commit `v<version>`; it pushes nothing.
The pushed tag runs `Release` (`npm-publish.yml`), which checks the tag, runs CI
on it and publishes that run's build. An alpha keeps changesets' pre mode
(`.changeset/pre.json`, tag `alpha`); a stable version runs `changeset pre
exit` first, so it consumes every changeset since the last stable release and
deletes `pre.json`. Work lands on `main` through pull requests and `main`
stays publishable; the `alpha` branch is optional, a place to gather work
for alphas before it lands. Merge `main` into a branch after a stable release
before cutting its next alpha, or that alpha sorts below the stable.

### Never twice

CI's `gate` job (`scripts/ci-tested.mjs`) finds the nearest ancestor of the
commit that a pushed CI run passed on. When everything since is release
bookkeeping, the test jobs are skipped and the run still succeeds, so Release
fires. Bookkeeping means:
- changelogs and `pre.json`;
- consumed (deleted) changesets;
- `package.json` changes to `version` or `@motionscript/*` ranges;
- an added fixture snapshot, whose corpus test `release.mjs` runs before
  committing it.

That covers a release commit; any other change runs everything.
A dispatch with `full` runs everything regardless. The build job always runs,
because Release publishes its artifact.

## CI

Triggers: pull requests to and pushes to `alpha` and `main`, `workflow_dispatch`
(with a `full` input), and `workflow_call` from Release on a tag. It publishes
nothing. A newer run on the same ref cancels the one in flight.
Everything runs on the runner itself, with no containers. The libraries are
built once and the tests fan out over that build:

- **`gate`**: whether this code already passed ("Never twice", above).
- **`build`**: `pnpm build:lib` and `apps/shaders` (the example apps import
  it), packed as the `build` artifact: every `dist/`, `packages/renderer/web/pkg`
  and `build-sha.txt`. The other jobs lint and typecheck with turbo's `--only`, so
  they never rebuild what the artifact holds.
  - The renderer's WASM comes from an `actions/cache` keyed on every Rust input
    (the `wasm` step's key in `ci.yml`: the crates, `Cargo.*`, `rust-toolchain.toml`, the
    `include_str!`'d `web/src/user-shaders.ts`, `build-wasm.sh`, `build-model-wasm.sh`, `wasm-env.sh`).
    On a hit `MS_WASM_CACHED=1` makes `build-wasm.sh` skip cargo, and the job
    installs no Rust. Turbo drops variables a task does not declare, so
    `turbo.json` lists it under the build's `passThroughEnv`.
  - On a miss it installs the pinned toolchain (`rust-toolchain.toml`),
    `Swatinem/rust-cache` and the `wasm-bindgen-cli` that `Cargo.lock` pins, then
    saves the new WASM.
  - A new crate input outside those paths must join both keys, or a stale WASM
    passes.
- **On the artifact, in parallel, no Rust** (`.github/actions/setup-built`:
  install and unpack):
  - **`lint-typecheck`**: `pnpm lint`; `sync-notice --check` (every published
    package carries the root `NOTICE`); `check-changesets` (the breaking marker,
    below); `check-deprecations` (a kit's `@deprecated` export is gone by the
    release it names); `pnpm typecheck`; and
    `node --test scripts/*.test.mjs`.
  - **`test-node`**: `pnpm -r test` without `browser`, `react` and `server`.
  - **`test-browser`** (2 jobs): `browser`'s vitest in `--shard i/2`, plus `react`
    in one job and `server` in the other. `browser` and `react` run in real
    Chromium, headed under Xvfb (`HEADED=1`), because headless Chromium on Linux
    reads a SwiftShader WebGPU canvas back empty. `server` needs no browser:
    it renders in-process on lavapipe (`mesa-vulkan-drivers`) and encodes with
    `ffmpeg`, both installed in that job.
  - **`runtimes`**: `server`'s `scripts/smoke.mjs` (one still, one short video
    with audio) on Node, Bun and Deno, then `scripts/compare.mjs` checks Bun's
    and Deno's files against Node's with ffmpeg's PSNR filter (45 dB floor) and
    that each video kept its audio track.
  - **`e2e`** (2 jobs): the wgpu lane, `wgpu-lane.ts --shard i/2`. Listed scenes
    are drawn in-process on lavapipe (`mesa-vulkan-drivers`) and diffed against
    `packages/e2e/wgpu-baseline/`. Each shard's `out/wgpu`, `out/wgpu-diff` and
    `out/wgpu-summary.json` upload for 5 days, pass or fail.
- **`rust`** (in parallel with `build`):
  - It runs `cargo test --locked --workspace`, with naga validating every WGSL
    module; `notices:check`; the renderer, text and 3D WASM builds; and
    `scripts/check-declarations.mjs`, which compares the committed
    `web/pkg*/*.d.ts` with the build, masking the rustc crate hashes in
    closure names (they differ between Windows and Linux builds).
  - `test:effects` imports core's `dist/`, so it runs in `lint-typecheck`.
  - A cached marker keyed on all of its inputs (the `passed` step's key) skips the job when
    exactly these inputs passed before.

Playwright's browsers are cached under `~/.cache/ms-playwright`, keyed on the
lockfile.

CI does not run `changeset status`, the docs site's registry build, or a build
of anything under `apps/` (their `typecheck` runs).

## Changesets

`.changeset/config.json` has one `fixed` group of the 19 public packages (`core`,
`docs`, `runtime`, `browser`, `renderer`, `react`, `server`, `cli`, `sdk`, the
four kits, `renderer-native` and its five platform packages): a bump to any
moves all to one version. `access` is
`public`, `baseBranch` `main`, `updateInternalDependencies` `patch`, and
`privatePackages` is `{ "version": false, "tag": false }`, so the apps, `e2e` and
`docs` are neither versioned nor tagged.

The repo is in **pre-release mode** (`.changeset/pre.json` has `mode` `pre` and
`tag` `alpha`): versions are `0.1.0-alpha.N` and publish under the `alpha`
dist-tag. A package that joins the group in pre mode needs no step of its own:
`changeset version` adds it to `pre.json`'s `initialVersions` at its current
version, and the group gives it the group's next `0.1.0-alpha.N` (`renderer` was
added at `0.1.0-alpha.7`, the group's version then). A changeset is pending until `changeset version` records its id in
`pre.json`'s `changesets` list; the file stays in `.changeset/`.

**A changeset accompanies every user-visible change to a published package**: a
behaviour change, a new or removed export. Run `pnpm exec changeset`, name the
packages and bump kind in the front matter, and write the note as the changelog
entry. A renamed API keeps a `@deprecated` shim until the next major.

**A change to what a stored document means is breaking** for every host that
keeps documents. That is renaming or removing anything a document can name (a
node type, a prop, a command or its arguments, an effect, a package a custom
node imports), and equally a stored value that now reads differently: a changed
**default** (rows are sparse, so every document leaving the prop out changes), a
changed **unit** (degrees to turns, pixels to a fraction of the box), or a changed
**meaning** (a coordinate space, an origin, a blend order, what `0` or `null`
means). Such a change ships with a way forward and a marked changeset:

1. **Make old documents read the same.** For one component, give its spec
   `renamed` / `migrate` (a unit or meaning change takes a new prop name, with
   the old one converted, never a new reading of the old key); for the document
   format, add a step to `DOCUMENT_MIGRATIONS` and bump
   `DOCUMENT_FORMAT_VERSION` (`packages/core/src/document/migrate.ts`, with a test).
2. **Start the changeset note with `**Breaking:**`**, say what each old name or
   value becomes, name each changed core prop or command as `type.prop`, and
   end with a `Migration:` paragraph giving the document migration in words
   (what the engine now does on open, and what a host with its own stored rows
   must do).

Hosts read that marker in the installed packages' changelogs to know which
releases need a migration of what they have stored, so a document-breaking change
without it reaches users silently. From 1.0 such a change is a major release.

Two checks hold this. `scripts/check-changesets.mjs` (CI) fails a note that says
"breaking" without opening with the marker, or a marked note without
`Migration:`, and warns on wording that suggests a changed default, unit or
meaning. Core's `fixture-corpus.test.ts` diffs the built-in vocabulary (every
type's props, their defaults and its commands) against the newest release's
`vocabulary.json` and fails for any removed type, prop or command or changed
default that no pending `**Breaking:**` note names in backticks. A changed unit
or meaning under the same name is invisible to both: that is what review is for.

## The saved-document corpus

`packages/core/test/fixtures/documents/<version>/` holds documents as each release
wrote them: `e2e/` (every e2e scene that names only core's types, as a one-track
project), `coverage/` (every built-in node type and command family, stills,
audio, 3D, expressions) and `vocabulary.json`. Core's `fixture-corpus.test.ts`
migrates, validates (strictly, against a registry) and builds every document in
every set, forever. **A set is never edited or deleted**: a document that stops
building needs a migration, not a new fixture. The corpus starts at `1.0.0`: the
0.x sets were deleted with the 0.x formats, which 1.0 does not read.

**Each release snapshots a new set.** `pnpm release snapshot` does it once
the release is on npm, on a branch at the release commit or after it
(`packages/core/package.json` carries the published version), and the commit
goes to `main` like any other (push it, or a pull request). It runs
`pnpm --filter @motionscript/e2e exec tsx scripts/snapshot-document-fixtures.ts`
on the build, runs core's `fixture-corpus.test.ts` on the new set, and commits
the folder (`test: snapshot <version> documents`). The script refuses an
existing folder (`--force` is only for redoing the set of the release it just
made). Until it runs, the vocabulary check compares against the release before,
and the consumed breaking notes no longer excuse their changes, so the corpus
test fails: that is the reminder.

## Release

`Release` (`npm-publish.yml`) runs on a pushed tag `v*`, one run per tag,
never cancelled. Re-run a failed one from its run page: it publishes only what
is missing.

1. **guard**: `node scripts/release.mjs check <tag>` refuses a tag that is not
   `v<x.y.z>` or `v<x.y.z>-alpha.<n>`, one that disagrees with the root and
   core `package.json`, and a stable tag whose commit is not on `origin/main`.
2. **ci**: the CI workflow on the tagged commit (`workflow_call`). Its gate
   skips the tests when the code passed before and only the release commit
   changed; the build and the addons always run, and are what gets published.
3. **publish**: unpacks that build and the addons, then
   `node scripts/release.mjs publish github --ci --prebuilt` as
   `github-actions[bot]`. `--prebuilt` refuses a build whose `build-sha.txt`
   isn't HEAD. No package embeds its version in `dist/`.

The steps:

- **Version** (`pnpm release version alpha|stable`, on your machine).
  `changeset pre enter alpha` or `pre exit`, then `changeset version` with
  every `@motionscript/*` peer range hidden from changesets (otherwise a
  prerelease, or a minor at 1.x, leaves the dependents' `workspace:^` peers and
  changesets forces a major), the manifests restored with only their version
  changed, then `node scripts/sync-root-version.js` (which copies
  `packages/sdk/package.json`'s version into every `fixed` package and the
  root `package.json`), then `pnpm install --no-frozen-lockfile`; committed as
  `ci: release <version>` and tagged `v<version>`. A stable version is cut
  only on `main` equal to `origin/main`; an alpha on any branch not behind its
  remote. It refuses a tag that exists, a version already on npm and a pending
  major nobody meant. `--dry-run` says what it would release.
- **Publish.** `pnpm build:lib` (skipped with `--prebuilt`) and `sync-notice`,
  then each `dist/browser/manifest.json` restamped with its package's version
  (a prebuilt tree was built before the version step), then each public package not on npm at the version is packed by `pnpm pack`
  (which rewrites `workspace:` ranges) and uploaded by
  `npm publish <tarball> --tag <alpha|latest>` (with `--provenance` in CI),
  four at a time under `--ci` and one at a time by hand (npm's one-time
  password), then tagged `@motionscript/<name>@<version>`. A package already on
  npm is skipped, so a rerun publishes only what is missing.
- **GitHub.** Pushes the package tags (never a branch), then `gh release create
  v<version> --verify-tag` with the first `## ` block of
  `packages/core/CHANGELOG.md` as notes (every package shares one version),
  `--prerelease` for an alpha.
- **Snapshot** (`pnpm release snapshot`, on your machine, after the publish).
  The release's document set (above), committed as
  `test: snapshot <version> documents`.
- **Trusted Publishing, no token.** The job has `id-token: write`; npm 11.5.1 or
  newer exchanges it. No `NPM_TOKEN` exists; a stored npm secret would be a
  defect. Each package needs a Trusted Publisher on npmjs.com (package →
  Settings → Trusted Publisher → GitHub Actions: organization
  `motionscript-dev`, repository `motionscript`, workflow `npm-publish.yml`,
  no environment). One missing fails that package with `E404 Not Found - PUT
  https://registry.npmjs.org/@motionscript%2f<name>`; **renaming the workflow
  file breaks publishing**, and each `package.json` `repository.url` must name
  this repository exactly.
- **Provenance only from a public repository.** npm attaches it to a trusted
  publish from a public repository and never from a private one.
- **A new public package is published once by hand.** npm sets up a Trusted
  Publisher only for a package that already exists. So a new package joins
  `pnpm-workspace.yaml` and the `fixed` group, goes out once with
  `pnpm release publish github` from a maintainer's machine (after its tag is
  pushed), then gets its Trusted Publisher.
- **A build by hand needs Rust for `renderer`**: rustup (the toolchain and target
  install from `packages/renderer/rust-toolchain.toml`) and `cargo install
  wasm-bindgen-cli --version <the wasm-bindgen version in
  packages/renderer/Cargo.lock> --locked`. The build runs under `sh` (Git Bash
  on Windows). A pack without the build fails in the renderer's `prepack`
  rather than shipping an empty `dist/`. `THIRD_PARTY_NOTICES.txt` is kept
  current by CI (`pnpm --filter @motionscript/renderer notices` regenerates it).
- **`renderer-native`'s addon is built per platform, by CI.** CI's `addons` jobs
  build it for darwin-arm64, darwin-x64 (cross-compiled on Apple silicon),
  linux-x64-gnu and linux-arm64-gnu (on Ubuntu 22.04, for glibc 2.35) and
  win32-x64-msvc, and the release workflow puts each into its platform package
  (`packages/renderer-native/npm/<platform>/ms-renderer-native.node`). The release
  publishes the platform packages first, and refuses to publish anything while
  one lacks its addon (each also refuses to pack without it). By hand, download
  a CI run's `renderer-native-<platform>` artifacts into those folders first; a
  local build makes only this machine's. `pnpm --filter
  @motionscript/renderer-native notices` regenerates the addon's notices, in the
  package and in every platform package.
- **`geography` generates its data on pack.** Its `prepack` generates `data/`
  when absent, from the sources pinned (tag and sha256) in
  `sources.lock.json`, then verifies it.
- **`biology` commits its data**, since the Protein Data Bank corrects files in
  place and an old one cannot be fetched again. Its `prepack` only verifies it.

## Releasing, step by step

**An alpha** (to try work in a host before it is stable), from the branch
holding it, with its changesets:

```sh
pnpm release version alpha --dry-run   # what it would release
pnpm release version alpha             # ci: release 1.7.0-alpha.0, tag v1.7.0-alpha.0
git push origin feat/thing v1.7.0-alpha.0
```

A host tries it by pinning `1.7.0-alpha.0`. Two branches can both compute the
same next alpha: the second is refused as an existing tag, so merge the first
branch's release commit into it, or add a changeset.

**A stable release**, from `main` once everything for it has merged:

```sh
git switch main && git pull --ff-only
pnpm release version stable --dry-run
pnpm release version stable            # ci: release 1.7.0, tag v1.7.0
git push origin main v1.7.0
# once it is on npm (about five minutes for every package):
git switch -c test/snapshot-1.7.0 && pnpm release snapshot   # then push it or open a pull request
```

**What is unreleased**: `git log --oneline $(git describe --tags --abbrev=0 --match "v*" --exclude "*-*" origin/main)..origin/main`,
and the pending changesets in `.changeset/` (`node scripts/status.mjs`).

**Going back.** A published version can't be changed or reused. In order of
preference:

1. Publish a fix: a patch changeset, then a stable release.
2. Point `latest` back at the last good version while the fix is made:
   `pnpm release retag 1.6.1` (`npm dist-tag add` for every package; new
   installs get it, exact pins are untouched), and `npm deprecate
   @motionscript/<name>@1.7.0 "<why>"` for each package of the bad one.
3. `npm unpublish` only within npm's 72-hour window and only when nothing
   depends on the version yet; the number can never be used again.

**A hotfix while `main` holds unready work**: branch `fix/...` from the last
stable tag, fix it with a patch changeset, cut and push an alpha from it to
try it, then merge it to `main` and release `main` once `main` is ready, or
revert or flag the unready work on `main` in the same pull request. Stable
versions are released only from `main`, never from a side branch.

**Habits that keep `main` publishable**: every user-visible change carries
its changeset; a change to what a stored document means ships with its
migration and a `**Breaking:**` note (above); a renamed API keeps a
`@deprecated` shim until the next major; release often, so each diff is small.

## The e2e baseline

The e2e suite is the wgpu lane: `packages/e2e/wgpu-lane.json` lists the scenes,
each drawn through `server` on a software adapter and diffed against the PNGs
committed in `packages/e2e/wgpu-baseline/` (`pnpm --filter @motionscript/e2e
test:e2e`). A change that moves pixels on purpose rebaselines with
`test:e2e -- --update` and commits the new PNGs, saying in the commit which scenes
moved and why. The committed PNGs were recorded on SwiftShader in a Chromium page;
Metal frames matched them within every scene's threshold, and lavapipe (what CI
draws on) is expected to, but a first CI run on lavapipe is the check. Record a
new baseline on Linux (lavapipe), not on a GPU. Workflow:
[`packages/e2e/README.md`](../../packages/e2e/README.md).

## The docs site

The docs (guides, API reference, tools) are
the docs site at [motionscript.dev/docs](https://motionscript.dev/docs), built outside this repository from the published packages, the API reference from their `.d.ts`. So a release reaches the docs when
the site moves its pin to it, and nothing here deploys anything.

# Root scripts: what to run when

Every command runs from the repository root. The detail behind each one is in
the runbook named beside it, and each script's header comment lists its flags.

## First time

```bash
pnpm install
pnpm --filter @motionscript/browser exec playwright install --with-deps chromium
pnpm build:lib
```

`build:lib` builds the renderer's WASM, so it needs Rust and `wasm-bindgen-cli`
at the version `packages/renderer/Cargo.lock` pins
(`packages/renderer/README.md`).

## Every day

| To | Run |
| --- | --- |
| Build every library (after pulling, or before a dev server) | `pnpm build:lib` |
| Rebuild one package while editing it | `pnpm --filter @motionscript/core dev` |
| Try a change in the example React host | `pnpm dev` (or `pnpm dev react`) |
| Start the Node host, alone or beside the React one | `pnpm dev engine`, `pnpm dev react engine` |
| Check before a push (CI's checks in one go) | `pnpm check` (`--no-build` after a fresh build, `--e2e` to add the e2e suite) |
| One part of that | `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` |
| Note a user-visible change to a published package | `pnpm exec changeset` (`runbooks/release-and-ci.md#changesets`), or `node scripts/changeset.mjs add <patch\|minor\|major> [package] < note.md` |
| Take a pending changeset out of the next release | `node scripts/changeset.mjs drop <id>` |
| See branches, versions, pending changesets, build freshness and running apps | `node scripts/status.mjs` (`--fetch` asks GitHub, `--npm` asks npm; `--json` feeds the workspace pane) |
| Stop whatever serves a port (an example app left running) | `node scripts/status.mjs --stop 5174` |

## Branches and releasing (`runbooks/release-and-ci.md`)

Work lands on `main` through pull requests, and nothing publishes on a push. A
release is a tag `pnpm release version` cuts and you push: `v<x.y.z>-alpha.<n>`
from any branch publishes under npm's `alpha`, `v<x.y.z>` from `main` under
`latest`. The Release workflow does the rest (`release.mjs publish github --ci
--prebuilt`).

| To | Run |
| --- | --- |
| Ship an alpha | `pnpm release version alpha` on the branch, then `git push origin <branch> v<version>` |
| Ship a stable version | `pnpm release version stable` on main, then `git push origin main v<version>` |
| See what a release would do | `pnpm release version alpha --dry-run` (or `stable`) |
| Snapshot the released documents | `pnpm release snapshot` once it is on npm, then push or open a PR |
| Point npm's `latest` back at a good version | `pnpm release retag <x.y.z>` |
| Publish by hand (a new package's first publish, or CI can't) | `pnpm release publish github` at the pushed tag |

By hand needs `npm login` and `gh auth login` first.

## Odd jobs

| To | Run |
| --- | --- |
| Copy the root `NOTICE` into every published package | `node scripts/sync-notice.mjs` |
| Clear build output and turbo's cache | `pnpm clean` |

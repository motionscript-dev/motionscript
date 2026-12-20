# @motionscript/cli

## 1.12.0

### Minor Changes

- 74db401: A component can keep its own pictures, video, sound and models: files under `components/<slug>/assets/`, imported by relative path (`import logo from "./assets/logo.png"`). The import is a string naming the asset, for an image or video fill's `src`, a sound or a model; the CLI declares the files to the engine. New export: `NODE_ASSET_EXTENSIONS`, and `bundleNodeFiles` takes a media file's manifest key as its text.
- e232b8d: Theme assets and default styles. A theme has one set of colours: a video mixes light and dark grounds scene by scene, so there are no theme modes. `checkTheme` checks a theme's `components` map (a component type to a saved style id), and `themeAssetFiles` lists the files a theme's assets name. The CLI gains `graphite`, a built-in theme over aliased base colours. `init --theme` copies a theme's file assets into `public/themes/<id>/` and lists them in `THEME.md` with their kind, role and usage, beside the theme's default component styles; `check` warns when one is missing.
- 91de256: **Breaking:** the Theme format. `@motionscript/sdk/theme` defines a theme as one JSON file (`<id>.theme.json`): colours, fonts, text styles, roles, aliases, motion, assets, rules and a Markdown guide, each entry with a usage note, with a JSON Schema at `@motionscript/sdk/theme/schema.json`. `compileTheme(theme, { base })` turns one into the tokens a document renders with (merging the theme it `extends`, following `{alias}` colours, writing `typography.default` from `roles.text` and `series-1`… from `roles.series`) and throws a `ThemeError` naming every problem; `checkTheme` lists them without throwing; `slugId` makes an entry id from a name.

  The engine's `Theme` type is renamed `ThemeTokens`, with no alias; document fields named `theme` are unchanged. Documents may carry `themeSource` (`{ id, revision }`), the theme their `theme` was compiled from, which rendering never reads. `colorOps.literal` reads a colour string without theme names, answering `null` for anything else.

  The CLI's styles are themes now: `themes [id]` replaces `styles`, `init --theme <id|auto|path>` replaces `--style` and also writes `themeSource` and a `THEME.md` for agents to read first, `still --theme a,b,c` replaces `still --style` (into `out/theme-frames/`), picks are recorded in `themes-recent.json`, and the error code is `UNKNOWN_THEME`. `check` warns on problems in the theme a document names and on a theme revision newer than the one compiled. The 22 built-in themes compile to the same colours and type the styles held, plus `series-1` to `series-3`.

  Migration: stored documents need no change. Code that names the engine's `Theme` type imports `ThemeTokens`; scripts use `themes` and `--theme` where they used `styles` and `--style`, and handle `UNKNOWN_THEME`.

- 209ee2d: Theme interchange. `@motionscript/sdk/theme` converts a theme to and from W3C DTCG tokens (`toDtcg` / `fromDtcg`, the theme's other fields carried in `$extensions["dev.motionscript"]`), Figma variables (`toFigmaVariables` / `fromFigmaVariables`, a multi-mode file read in its default mode) and a design-system `tokens.json` (`toDesignSystem` / `fromDesignSystem`), detects which one a file is (`detectThemeFormat`), and writes a printable HTML theme sheet (`themeSheet`) and a HyperFrames-style `frame.md` (`toFrameMd`). The CLI adds `themes import <file> [--from dtcg|figma|design-system]` and `themes export <id|path> --to dtcg|figma|design-system|sheet|frame`.
- 3d923f3: Theme rules. `checkThemeRules({ theme, base, nodes, frames })` in `@motionscript/sdk/theme` checks a document against its theme's `rules` (`maxPerFrame`, `onlyFonts`, `noRawColors`, `contrast`, `safeArea`, `textLength`) and answers warnings, each with a fix, plus notes on what it skipped. It is pure and host-neutral: a host passes nodes as written and, for the frame rules, what it drew at the frames it sampled. `paintsOf`, `paintColor`, `contrastRatio`, `colorDistance` and `describeRule` come with it. `motionscript check` reports a theme's rules as warnings, its frame rules over the frames it already measures for layout; a theme's own `noRawColors` and `safeArea` replace the generic hex and title-safe warnings.

### Patch Changes

- Updated dependencies [8db8673]
- Updated dependencies [74db401]
- Updated dependencies [dd026f5]
- Updated dependencies [b00c749]
- Updated dependencies [5b87bb2]
- Updated dependencies [03973a6]
- Updated dependencies [2b74009]
- Updated dependencies [e232b8d]
- Updated dependencies [91de256]
- Updated dependencies [209ee2d]
- Updated dependencies [262f6de]
- Updated dependencies [3d923f3]
- Updated dependencies [44c8c44]
- Updated dependencies [0bd8d11]
  - @motionscript/code@1.12.0
  - @motionscript/server@1.12.0
  - @motionscript/core@1.12.0
  - @motionscript/sdk@1.12.0
  - @motionscript/charts@1.12.0
  - @motionscript/geography@1.12.0
  - @motionscript/math@1.12.0

## 1.11.0

### Minor Changes

- 5a30e6b: `open` never imports a copy of a project on its own. When the project a document is linked to is gone from the editor, it answers `LINK_GONE` (with the `projectId`) instead of importing and relinking a new one. When an editor refuses to import an unlinked document beside projects of the same name (409 `NOT_LINKED`), `open` answers `NOT_LINKED` with the editor's `candidates`. Both import nothing and name the way on: `--into <projectId>` or `--new`; `open --new` now sends `new: true`, which an editor that does not know it ignores. Links in `.motionscript/editor.json` are kept per editor and workspace (the one `/status` reports), so a dev and a release build of an editor keep a link each; files written by earlier versions read as before.
- 964f1c9: `open --workspace <folder|id|name>` imports only into an editor that has that workspace open; any other answers `WRONG_WORKSPACE` (naming the workspace that is open) and imports nothing. A workspace folder is matched by the id in its `workspace.json`. `editors` and `doctor` say which workspace each running editor has open (`doctor --json` editors carry `id`, `installed` and `workspace`). The workspace an editor's `/status` reports as `{ id, name }` now keys a document's link by its id: before, that object made the link unreadable, so the next `open` found none and imported again.
- 85524a4: Exports can average subframes. A new `sampling` option (`{ samples, shutter, shutterAngle }`) on `session.export`, `session.image`, `exportVideo`, stills, the server's `renderVideo`/`renderImage`, and the CLI's `render`/`still` (`--samples`, `--shutter <degrees>`) draws each frame `samples` times and averages the draws in linear light. With `shutter` on, each draw is at its own time across `shutterAngle` degrees of the frame (default 180, 16 samples), so motion blurs along its real path: rotation into arcs, scale radially, letter animation letter by letter, 3D objects against the camera with correct occlusion. Each draw is also shifted by a fraction of a pixel (antialiasing, so `supersample` now defaults to 1 from 4 samples), and in 3D moves the eye across the lens (depth of field, replacing the `dof` post pass while sampling) and shadow-casting lights across their area (soft shadows). The offsets follow one fixed sequence, so a frame always comes out the same. The default is unchanged: one sample, no shutter.

  The `motionBlur` effect is now its node's own shutter (`length` the angle, `alignment` the phase): a sampled export draws its subtree at those times instead of the velocity smear, which stays for the preview and one-sample exports. A 3D viewport's new `shutter` prop (degrees) does the same for 3D. A renderer that cannot average reports an `export:samples` issue and draws each frame once.

### Patch Changes

- Updated dependencies [be0cd78]
- Updated dependencies [b20b06d]
- Updated dependencies [e794395]
- Updated dependencies [d025810]
- Updated dependencies [76ca560]
- Updated dependencies [47394d6]
- Updated dependencies [65c2be0]
- Updated dependencies [85524a4]
  - @motionscript/core@1.11.0
  - @motionscript/sdk@1.11.0
  - @motionscript/server@1.11.0
  - @motionscript/math@1.11.0
  - @motionscript/charts@1.11.0
  - @motionscript/code@1.11.0
  - @motionscript/geography@1.11.0

## 1.10.0

### Patch Changes

- Updated dependencies [b37f99e]
- Updated dependencies [b37f99e]
- Updated dependencies [b37f99e]
  - @motionscript/core@1.10.0
  - @motionscript/code@1.10.0
  - @motionscript/charts@1.10.0
  - @motionscript/geography@1.10.0
  - @motionscript/math@1.10.0
  - @motionscript/sdk@1.10.0
  - @motionscript/server@1.10.0

## 1.9.0

### Patch Changes

- Updated dependencies [0301659]
- Updated dependencies [706ba6a]
  - @motionscript/core@1.9.0
  - @motionscript/math@1.9.0
  - @motionscript/charts@1.9.0
  - @motionscript/code@1.9.0
  - @motionscript/geography@1.9.0
  - @motionscript/sdk@1.9.0
  - @motionscript/server@1.9.0

## 1.8.0

### Patch Changes

- Updated dependencies [cc30420]
- Updated dependencies [cc30420]
  - @motionscript/core@1.8.0
  - @motionscript/charts@1.8.0
  - @motionscript/code@1.8.0
  - @motionscript/geography@1.8.0
  - @motionscript/math@1.8.0
  - @motionscript/sdk@1.8.0
  - @motionscript/server@1.8.0

## 1.7.0

### Minor Changes

- b2c156e: `check` measures where nodes land once each command settles and halfway through each track, and warns on a node more than 2% off the frame, text outside the title-safe area, text on top of text or across the edge of a large node, and text spilling out of its own box, each at the node's path with the time it happens. `--no-layout` skips it.
- 9178925: `check --motion` renders the timeline at 160 px wide, ten samples a second, and warns where the picture holds for more than 2.5 s even though commands are running: a slow drift under the whole clip no longer hides a hold. A sample counts as still when a frame 0.7 to 1.3 s before it looks the same tile by tile, so a drift or a pulse reads as still and a 0.4 s entrance does not. The end card, stills and stretches the command check already reports are left out. It costs a few seconds (about 4.5 s for a 30 s clip on a fast GPU), so it is not on by default.
- 9802575: A document project's own node types: `components/<slug>/node.tsx` (and the files beside it) is compiled by every command and registered on the engine, with nothing installed in the project. A component imports `@motionscript/sdk/v1` and a kit's `/v1`, linked to the modules the command loaded. `check` reports compile errors by file and line, imports that cannot link and keys a kit already has, and warns where a component breaks the design rules; `nodes` lists components with their `origin`; `init --component "<Name>"` starts one.
- ad90869: `motionscript filmstrip` draws contact sheets of the timeline: a frame every `--every` seconds (0.5 by default), each track's first and last frame and the frame each command settles on, each labelled with its number and time. `--from`, `--to`, `--scale`, `--cols` and `--out`; `--json` maps every cell to its frame, time, track and reason. No ffmpeg and no system fonts.
- bcff55a: A style library: 22 styles, each a document `theme` (eight colour tokens and six type presets every style shares) with its fonts, a way of moving (entrance, stagger, eases, overshoot) and what to avoid. `motionscript styles [--tag]` lists them; `init --style <id|auto>` starts a project in one, fetching its fonts (bundled faces stand in offline) and recording the pick, so `auto` takes the least recently used; `still --style a,b,c` renders the same frame under each into `out/style-frames/`.
- cc0c688: `doctor --json` is a summary: `{ version, ok, stills, video, node, gpu, ffmpeg, problems: [{ what, fix }], editors: [{ name, running, ready }] }`, each problem on one line of at most 300 characters. `--verbose` gives the full report as before: every probe's detail, the project and the editor files.
- b5af9ff: Components travel between a document project and an editor. An editor's status may list `features`; `open` refuses a project with `components/` (`NOT_SUPPORTED`, nothing imported) unless its editor lists `"components"`. `pull` reports the component folders the editor wrote under `components/`: one line each, and `components: [{ slug, key }]` under `--json`.
- d6bf6cd: `nodes <type> --json` lists only what a type adds to its `base` (`node2d`, `node3d` or `audio`), plus any shared prop it describes differently, and names a chart style's presets instead of spelling them out. `nodes --json` and the new `nodes base --json` give each base's shared props and commands once, and the list gives each type's own commands. `--all` keeps the whole of each type, as before. `nodes text --json` goes from 7.4k to 1.8k characters, `nodes barChart --json` from 19.6k to 3.2k.

### Patch Changes

- 45a3cb8: `check` fails a prop or command argument of kind `alignment` (`pivot`, `align`, `targetAnchor`) that is not one of the nine names, such as `"bottom"`, and names the one meant (`"bottomCenter"`). The render threw on it.
- b05682a: `check` warns where a track holds still for more than 2.5 s: no command running (each loop pass counted, an unlimited loop to the end of the clip) and no video playing. The last track's final 1.5 s is its end card and never counts. The warning names the span in seconds and frames, on `tracks[i]`.
- 03e90b2: `check` warns when a `moveTo` path is written in the unit box a `path` node uses: a move walks its path in x/y pixels, so such a path barely moves the node.
- c43fb41: `check` warns on a colour written as hex in a document that has a theme, naming the theme's colours, since a style change leaves a literal as it is.
- 2fd5dc9: `check` warns on a component whose `render` never draws (it returns a Graphics2D, or builds one and drops it), with the call that paints it. A render that hands its context to a helper, or a spec with `children`, is left alone.
- a4817aa: `--json` output is written on one line, without indentation: about half the characters for an agent that re-reads it on every later turn. The value is unchanged, and output without `--json` is as before.
- 4de5580: A font file is also declared under the family its file name says, and under its family without the style words a static instance carries ("DM Sans 9pt", "Space Grotesk Light", "Bricolage Grotesque 96pt ExtraBold"), so `fonts add "DM Sans"` is set by `fontFamily: "DM Sans"` and `check` accepts it. An alias never replaces another file's face.
- 933c150: `still --style` sets each style frame in the style's own families instead of the bundled fallbacks: they are fetched once into a font cache outside the project (`$MOTIONSCRIPT_HOME/fonts/`) and served from there, never written to `public/`. `init --style` copies its fonts from the same cache. A fallback stands in only for a family that cannot be fetched, or with `--no-install` for one not cached.
- 052a1cb: Snappier style motion: fade, rise, pop and slide entrances take 0.25 to 0.5 seconds (0.45 to 0.5 for a calm style), a drawn-on entrance at most a second, and every stagger 0.05 to 0.12 seconds. Seven styles changed: annual-report, dark-lecture, editorial-serif and midnight-luxe fade in 0.5 s; their staggers and blackboard-math's are 0.12 s; acid-sport and mono-brutalist stagger 0.05 s, and mono-brutalist slides in 0.25 s.
- c06e00e: Validation checks a 3D stage's `environment` and `post`: a kind the renderer does not draw (`"hdri"`, a `"vignette"` pass) or a field its kind lacks (`intensity` on `bloom`) is an issue, where the renderer dropped it without a word. A component built on the 3D stage module is checked the same way when a registry is given.
- Updated dependencies [3b7d545]
- Updated dependencies [851e12c]
- Updated dependencies [b1b1a91]
- Updated dependencies [ed74c07]
- Updated dependencies [56e8dd6]
- Updated dependencies [307e2c0]
- Updated dependencies [c06e00e]
  - @motionscript/core@1.7.0
  - @motionscript/server@1.7.0
  - @motionscript/charts@1.7.0
  - @motionscript/code@1.7.0
  - @motionscript/geography@1.7.0
  - @motionscript/math@1.7.0
  - @motionscript/sdk@1.7.0

## 1.6.1

### Patch Changes

- Updated dependencies [3fc9618]
  - @motionscript/math@1.6.1
  - @motionscript/core@1.6.1
  - @motionscript/server@1.6.1
  - @motionscript/charts@1.6.1
  - @motionscript/code@1.6.1
  - @motionscript/geography@1.6.1
  - @motionscript/sdk@1.6.1

## 1.6.1-alpha.0

### Patch Changes

- Updated dependencies [3fc9618]
  - @motionscript/math@1.6.1-alpha.0
  - @motionscript/core@1.6.1-alpha.0
  - @motionscript/server@1.6.1-alpha.0
  - @motionscript/charts@1.6.1-alpha.0
  - @motionscript/code@1.6.1-alpha.0
  - @motionscript/geography@1.6.1-alpha.0
  - @motionscript/sdk@1.6.1-alpha.0

## 1.6.0

### Patch Changes

- Updated dependencies [fad6d0e]
  - @motionscript/math@1.6.0
  - @motionscript/core@1.6.0
  - @motionscript/server@1.6.0
  - @motionscript/charts@1.6.0
  - @motionscript/code@1.6.0
  - @motionscript/geography@1.6.0
  - @motionscript/sdk@1.6.0

## 1.6.0-alpha.0

### Patch Changes

- Updated dependencies [fad6d0e]
  - @motionscript/math@1.6.0-alpha.0
  - @motionscript/core@1.6.0-alpha.0
  - @motionscript/server@1.6.0-alpha.0
  - @motionscript/charts@1.6.0-alpha.0
  - @motionscript/code@1.6.0-alpha.0
  - @motionscript/geography@1.6.0-alpha.0
  - @motionscript/sdk@1.6.0-alpha.0

## 1.5.0

### Minor Changes

- 23298a5: `open` no longer imports a new copy every time. The first `open` records the project the document became in `.motionscript/editor.json` beside it, and later ones update that project in place (`--into <projectId>` names another, `--new` imports a copy; an editor that cannot update in place is reported). The new `pull` writes the project open in the editor back to the document, with its media in `public/`, keeping the replaced file in `.motionscript/`; a family it reports missing that `public/fonts/` already holds is not repeated.

  Italic fonts work: a face is declared under the family, weight and slant the file itself declares, so `Lora-BoldItalic.ttf` no longer replaces `Lora-Bold.ttf`, and `PlayfairDisplay-Bold.ttf` declares "Playfair Display". The new `fonts` command lists the faces a render can use, and `fonts add "<Family>"` downloads a Google Fonts family, every weight and italic, into `public/fonts/`.

  Map nodes draw: the geography kit's outlines are read from the data `@motionscript/geography` ships (or `public/geo/v1/`), where before no source was registered and every globe and border rendered blank.

  `check` also warns about italic text with no italic face, a family named "X Italic", `path` data written in pixels instead of its unit box, and map nodes with no map data.

  An image's size is read from its bytes when its extension names another format (a `.png` holding WebP, as an editor may store it), where before it was left undeclared.

  `init`'s `.gitignore` also leaves out `.motionscript/`, where `open` and `pull` keep the editor link and backups.

### Patch Changes

- Updated dependencies [61372f1]
  - @motionscript/core@1.5.0
  - @motionscript/charts@1.5.0
  - @motionscript/code@1.5.0
  - @motionscript/geography@1.5.0
  - @motionscript/math@1.5.0
  - @motionscript/sdk@1.5.0
  - @motionscript/server@1.5.0

## 1.4.1

### Patch Changes

- @motionscript/core@1.4.1
- @motionscript/server@1.4.1
- @motionscript/charts@1.4.1
- @motionscript/code@1.4.1
- @motionscript/geography@1.4.1
- @motionscript/math@1.4.1
- @motionscript/sdk@1.4.1

## 1.4.1-alpha.0

### Patch Changes

- @motionscript/core@1.4.1-alpha.0
- @motionscript/server@1.4.1-alpha.0
- @motionscript/charts@1.4.1-alpha.0
- @motionscript/code@1.4.1-alpha.0
- @motionscript/geography@1.4.1-alpha.0
- @motionscript/math@1.4.1-alpha.0
- @motionscript/sdk@1.4.1-alpha.0

## 1.4.0

### Patch Changes

- Updated dependencies [c3c26c7]
  - @motionscript/core@1.4.0
  - @motionscript/charts@1.4.0
  - @motionscript/code@1.4.0
  - @motionscript/geography@1.4.0
  - @motionscript/math@1.4.0
  - @motionscript/sdk@1.4.0
  - @motionscript/server@1.4.0

## 1.4.0-alpha.0

### Patch Changes

- Updated dependencies [c3c26c7]
  - @motionscript/core@1.4.0-alpha.0
  - @motionscript/charts@1.4.0-alpha.0
  - @motionscript/code@1.4.0-alpha.0
  - @motionscript/geography@1.4.0-alpha.0
  - @motionscript/math@1.4.0-alpha.0
  - @motionscript/sdk@1.4.0-alpha.0
  - @motionscript/server@1.4.0-alpha.0

## 1.3.1

### Patch Changes

- Updated dependencies [2ef8ed0]
  - @motionscript/core@1.3.1
  - @motionscript/charts@1.3.1
  - @motionscript/code@1.3.1
  - @motionscript/geography@1.3.1
  - @motionscript/math@1.3.1
  - @motionscript/sdk@1.3.1
  - @motionscript/server@1.3.1

## 1.3.1-alpha.0

### Patch Changes

- Updated dependencies [2ef8ed0]
  - @motionscript/core@1.3.1-alpha.0
  - @motionscript/charts@1.3.1-alpha.0
  - @motionscript/code@1.3.1-alpha.0
  - @motionscript/geography@1.3.1-alpha.0
  - @motionscript/math@1.3.1-alpha.0
  - @motionscript/sdk@1.3.1-alpha.0
  - @motionscript/server@1.3.1-alpha.0

## 1.3.0

### Minor Changes

- bf808b9: New `motionscript` command (`npx @motionscript/cli`): `init`, `doctor`, `nodes`, `check`, `still` and `render` make a video from a JSON document with no editor and no browser, every command answering in JSON with `--json` for coding agents. A document project renders with every kit and a bundled Inter and JetBrains Mono, and every file in `public/` is declared to the engine for you. `editors`, `open` and `mcp` reach an installed editor through the editor connection files in `~/.motionscript/editors/`.

### Patch Changes

- Updated dependencies [3dc4d36]
- Updated dependencies [ae71c64]
  - @motionscript/server@1.3.0
  - @motionscript/core@1.3.0
  - @motionscript/charts@1.3.0
  - @motionscript/code@1.3.0
  - @motionscript/geography@1.3.0
  - @motionscript/math@1.3.0
  - @motionscript/sdk@1.3.0

## 1.3.0-alpha.0

### Minor Changes

- bf808b9: New `motionscript` command (`npx @motionscript/cli`): `init`, `doctor`, `nodes`, `check`, `still` and `render` make a video from a JSON document with no editor and no browser, every command answering in JSON with `--json` for coding agents. A document project renders with every kit and a bundled Inter and JetBrains Mono, and every file in `public/` is declared to the engine for you. `editors`, `open` and `mcp` reach an installed editor through the editor connection files in `~/.motionscript/editors/`.

### Patch Changes

- Updated dependencies [3dc4d36]
- Updated dependencies [ae71c64]
  - @motionscript/server@1.3.0-alpha.0
  - @motionscript/core@1.3.0-alpha.0
  - @motionscript/charts@1.3.0-alpha.0
  - @motionscript/code@1.3.0-alpha.0
  - @motionscript/geography@1.3.0-alpha.0
  - @motionscript/math@1.3.0-alpha.0
  - @motionscript/sdk@1.3.0-alpha.0

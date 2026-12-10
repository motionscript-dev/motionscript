# @motionscript/cli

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

# @motionscript/sdk

**Motion Script** is a TypeScript framework for making videos with code.
Describe animations as documents of nodes and commands, then preview
them live in the browser and export straight to MP4 — no timeline UI, no
keyframe panel, just a codebase you can version, review, and generate.

`@motionscript/sdk` is the flagship package: the authoring surface of
[`@motionscript/core`](https://github.com/motionscript-dev/motionscript/tree/main/packages/core) (the document model, scene graph, layout,
and the factories a node type is written with) behind a single import.

## Getting started

Install it with a rendering backend such as
[`@motionscript/browser`](https://github.com/motionscript-dev/motionscript/tree/main/packages/browser):

```bash
npm install @motionscript/sdk @motionscript/core @motionscript/browser
```

`@motionscript/core` is a peer dependency rather than a bundled one: the
backend and every component kit share the one copy your project installs,
because two copies of the engine in one module graph break class identity
(a component generates a class, and identity is per copy).

## Quick example

```ts
import { createBrowserEngine } from '@motionscript/browser';
import type { CompositionDocument } from '@motionscript/sdk';

// A scene is data: a tree of nodes, then commands placed at times.
const doc: CompositionDocument = {
  kind: 'composition',
  nodes: [
    { id: 'card', type: 'rect', parentId: null, layerOrder: 0,
      props: { width: 400, height: 400, fill: 'white', cornerRadius: 20 } },
    { id: 'lens', type: 'ellipse', parentId: 'card', layerOrder: 0,
      props: { width: 350, height: 350, fill: 'black' } },
  ],
  commands: [
    // Slide the lens 300px over 3 seconds.
    { id: 'slide', type: 'to', targetId: 'lens', at: 0, duration: 3, args: { x: 300 } },
  ],
};

const engine = await createBrowserEngine();
const session = engine.open({ document: doc, target: document.querySelector('canvas')! });
session.playback!.play();
```

A scene is data: nodes, and commands placed at times, so any frame can be asked
for directly and a seek costs the same in either direction. Custom drawing, and
anything JSON cannot express, belongs in a component registered with the engine
and named by key (see [Writing a node type](#writing-a-node-type)). Flow layout,
fills, gradients, filters, WGSL shader effects, paths, text, audio and 3D are
all supported. See the
[docs](https://motionscript.dev/docs) for the full feature set.

## What's in here

- **Documents & projects**: the `ProjectDocument`, `StillDocument`,
  `CompositionDocument` and `AudioDocument` types, `asProjectDocument`,
  `validateDocument`, `migrateDocument` (and `DOCUMENT_FORMAT_VERSION`,
  `DocumentTooNewError`, `migrateNodeProps`) for documents saved by older
  releases, and the `Registry` a document compiles against.
- **Nodes**: geometry (`Rect`, `Ellipse`, `Path`, `Polygon`,
  `Polygram`, `MaskGroup`, `BooleanGroup`), text (`Text`,
  `NumberNode`), structure (`Canvas2D`, `Canvas3D`, `Camera`), and
  media (`Video`; images are a fill, `Fills.image`). Layout is the `flow` prop,
  through `flowOps`. Each is a component: call it to build one
  (`Rect({ fill: 'red', children: [...] })`).
- **Components**: the factories `component2d`, `component3d` and
  `componentAudio`, the `Types` a component's state is declared with,
  `commandsFor`, `provides`, and the modules a component spreads in and calls:
  `Paint`, `Flow`, `Shapes`, `Aim`, `Typeface`, `TextLayout`, `Material`,
  `View3D`.
- **Animation**: commands (`to`, `set`, `variableTo`/`variableSet` and a node
  type's own), each placed at a time, easing (`linear`, `easeIn`,
  `easeOut`, `easeInOut`), and interpolation (`lerpNumber`).
- **Styling & effects**: `Fills`, `Effects`, `Adjustments`, `VideoAdjustments`,
  `AudioEffects`, plus the `Stroke`/`Shadow`/`Corners` attribute types.
- **Audio**: the `SoundNode` and `AudioBus` nodes, and `ramp`/`hold` for
  JSON automation of their levels, speed and effects.
- **Utilities**: `createRef`, `clamp`, `generateList`, `createContext`,
  `Random`, and `deprecate` / `warnDeprecated` (with the `Deprecation` notice),
  which keep a retired export working while warning once, in development, what
  replaces it and which release removes it.
- **Component machinery**: `@motionscript/sdk/component`, what a component
  package needs beyond the barrel: number formatting, text defaults, the named
  shape outlines and the orbit-camera lerps. It is a subpath because a scene
  author never needs it.
- **Themes**: `@motionscript/sdk/theme`, the Theme format: a whole look in one
  JSON file (`<id>.theme.json`) with colours, fonts, text styles, finishes (how
  a colour is laid on, a WGSL function), node styles, plates (finished example
  scenes), roles, aliases, motion, assets, rules and a Markdown guide, each
  entry with a usage note. `compileTheme(theme, { base })` turns one into the
  `ThemeTokens` (`colors`, `typography`, `finishes`, `styles`) a document's
  `theme` holds; `checkTheme` lists
  what is wrong with one without throwing; `slugId` makes an entry id from a
  name. The JSON Schema is `@motionscript/sdk/theme/schema.json`. A document
  records the theme it was compiled from in `themeSource` (`{ id, revision
  }`), which the engine never reads. A colour's value may be an alias
  (`"{coral-500}"`). `themeAssetFiles` lists the files a theme's `assets` name;
  `components` maps a node type to the style it starts in, which only a host
  applies.
- **Default themes**: `@motionscript/sdk/themes/<id>.theme.json`, with
  `<id>/<plate>.json` for each plate, a picture of it (`<id>/<plate>.jpg`) and
  a sheet of them all (`<id>/sheet.jpg`); `index.json` lists the ids. They are
  written in `themes/<id>/` and built by `scripts/build-themes.mjs`; after
  changing one, redraw its pictures with `pnpm theme-pictures <id>` in the cli.
- **Lightings to copy from**: `looks/*.wgsl`, scripts for `Lighting.shader`
  ([`looks/README.md`](looks/README.md)). `look-scripts.test.ts` in `renderer-native`
  draws each.
- **Theme rules**: `checkThemeRules({ theme, base?, nodes, frames? })`
  checks a document against its theme's `rules` (`maxPerFrame`, `onlyFonts`,
  `noRawColors`, `namedStyles`, `contrast`, `safeArea`, `textLength`) and answers warnings,
  each with a `fix`, plus `notes` on what it skipped (a kind this format does
  not know, a frame rule given no frames). It reads no document format and does
  no I/O: a host passes each node as written (`ThemeRuleNode`: its document
  path as `ref`, its words, `variant`, `fontFamily`, `fill` and every paint
  with its path, which `paintsOf(props)` collects) and, for `maxPerFrame`,
  `contrast` and `safeArea`, the nodes it drew at the frames it sampled
  (`ThemeRuleFrame`: the frame size, the scene's ground, and back to front each
  node's `ref`, pixel bounds, opacity, the fill and paints in effect, and a
  text's glyph box). `contrast` is WCAG 2's ratio, text over the fills under its
  centre, checked in every mode; `noRawColors`' `tolerance` is an OKLab
  distance (0.05 by default). `contrastRatio`, `colorDistance`, `paintColor` and
  `describeRule` are the helpers it uses.
- **Theme interchange**, pure functions with no I/O: `toDesignSystem` /
  `fromDesignSystem` (a design system's `tokens.json`: lists of named colours
  and type styles with usage notes), `toDtcg` / `fromDtcg` (W3C Design Tokens:
  `color`, `font` and `text` groups, `{color.id}` references; each `$value` is
  in one mode, and every mode's value rides in
  `$extensions["dev.motionscript"].modes`, so one file holds the whole theme),
  `toFigmaVariables` / `fromFigmaVariables` (the Figma REST API's local
  variables: one collection with a mode per theme mode, `VARIABLE_ALIAS` for
  aliases; reading takes the modes of the collection with most of them, so a
  primitives collection aliased by a light/dark one comes in whole),
  `detectThemeFormat`, `themeSheet` (a printable, self-contained HTML theme
  sheet; fonts from Google are linked) and `toFrameMd` (a HyperFrames-style
  `frame.md`: JSON-valued YAML front matter with the colours per mode and the
  type scale, then a Markdown body). The readers are tolerant: they mint ids
  from names, read sizes in `px`, `em` or `%`, and guess roles from
  conventional ids.
- **Conventional theme names**, from the barrel and from `@motionscript/sdk/theme`:
  `THEME_COLOR_NAMES` (`background`, `surface`, `ink`, `muted`, `primary`,
  `secondary`, `accent`, `rule`), `seriesColor(n)` (`series-1`…) and
  `THEME_TEXT_NAMES` (`title`, `heading`, `body`, `label`, `figure`, the text
  `variant`s kits set their words in). A kit's default names them with a literal
  fallback, `themeColor("surface", "#15130e")`, which is the string
  `"var(--surface, #15130e)"`: the theme's `surface` when the document's theme
  has one, else `#15130e`, so an unthemed document looks as it did. A text
  variant a theme lacks sets nothing, so it needs no fallback.

Component packages such as [`@motionscript/code`](https://github.com/motionscript-dev/motionscript/tree/main/packages/components/code) and
[`@motionscript/math`](https://github.com/motionscript-dev/motionscript/tree/main/packages/components/math) are not bundled here. They are
built on this package and take it as a peer dependency. Install one as a
dependency; each package's `registry.json` names the files a copy of one of its
components takes. Library kits, such as charts and maps, are source
[`motionscript add`](https://github.com/motionscript-dev/motionscript/tree/main/packages/cli#library-kits)
copies into a project. The rules a package follows are
in [`packages/components/CLAUDE.md`](https://github.com/motionscript-dev/motionscript/blob/main/packages/components/CLAUDE.md).

## What is deliberately not here

`Engine`, `Session`, `PlaybackController`, `ClipStore`, `StateEvaluator`,
`AssetManager`, the platform seams (`Ticker`, `StorageAdapter`) and the render
backends (`CanvasRenderContext2D`, `NullRenderContext`) are what a host builds;
import them from `@motionscript/core`. Members prefixed `_` are outside the API.

## How the surface is defined

The package names no symbol. `.` is `export * from '@motionscript/core/sdk'` and
`./component` is `export * from '@motionscript/core/component'`. The curated
lists live in core, in `src/sdk/index.ts` (named exports, no wildcards) and
`src/component.ts` (eight `export *` lines), so there is one list rather than two
that drift. `./theme` is the exception: the Theme format is tooling around a
document, not engine, so its code lives here (`src/theme/`), built on core's
types and `colorOps`; the conventional names it re-exports are core's, since
kits name them from the barrel. A name an author would reasonably reach for is added to core's
`src/sdk/index.ts`; rebuilding core adds it here with no edit in this package.
One that only a host or a test needs stays in core. `FillChain` is a class in
core but exported as a type here: named, never constructed.

### Versioned paths

`./v1` and `./v1/component` are the component API, today exactly `.` and
`./component`. A custom component imports `@motionscript/sdk/v1` (and each kit's
`@motionscript/<kit>/v1`); a bare `@motionscript/sdk` means the latest API, for
npm users who follow the newest release. A version only grows: a name may join
it, but removing or renaming one needs the next, and core's
`src/sdk/tests/versions.test.ts` fails if one goes.
`src/tests/versions.test.ts` here checks what each path hands out.

The types and values resolve through core's built `dist/`, so nothing imports
until core has been built. `src/tests/sdk-parity.test.ts` in core compares this
barrel's value names with core's `sdk/index.ts`; it fails when core's `dist/` is
stale or absent.

## Writing a node type

A node type is one object handed to a factory. `key` is its document key;
`state` its entries, plain values or `Types` builders, plus whatever modules it
spreads in; `commands` what it does on the timeline; `render` what it draws:

```ts
import { component2d, Graphics2D, Paint, Types } from '@motionscript/sdk';
import { createBrowserEngine } from '@motionscript/browser';

export const Gauge = component2d({
  key: 'gauge',
  state: { ...Paint.state, value: Types.number(0, { min: 0, max: 1 }) },
  commands: { ...Paint.commands, fillUp: { args: ['value'] } },
  render: (ctx, state) => Paint.draw(ctx, state, new Graphics2D().ellipse({
    width: ctx.size.width, height: ctx.size.height, ratio: 0.75, startAngle: -90, sweep: 360 * state.value,
  })),
});

const engine = await createBrowserEngine({ nodes: [Gauge] });
```

The factory generates the node class, declares its key and writes its entries
and commands where the registry reads them, so a document can name `gauge`
once it is handed to an engine. Calling `Gauge({ value: 0.4 })` builds one in
code, typed by its entries. No decorators and no JSX are needed: a component
compiles with plain TypeScript. Built into your own app, it can import the
bare `@motionscript/sdk` and move with each release; a custom component that a
host loads as source imports `@motionscript/sdk/v1` instead (see
[Versioned paths](#versioned-paths)). The guide is the
[custom node docs](https://motionscript.dev/docs/custom-node/introduction).

## Loading from a CDN

`dist/browser/` holds one ES module per export. Core is a peer, so the modules
leave `@motionscript/core`, `/sdk` and `/component` as imports, and `dist/browser/manifest.json` maps each
export to its file and lists core under `peers`. An import map names
`@motionscript/sdk` (and its subpaths) and `@motionscript/core` (and its
subpaths) once, and every kit loaded beside them shares both.

This package has no rendering backend of its own. Pair it with
[`@motionscript/browser`](https://github.com/motionscript-dev/motionscript/tree/main/packages/browser) (WebGPU), and use
[`@motionscript/react`](https://github.com/motionscript-dev/motionscript/tree/main/packages/react) to mount a player in a React app. See the
[docs](https://motionscript.dev/docs) for the full API reference.

## Development

From the monorepo root:

```bash
pnpm --filter @motionscript/sdk build
pnpm --filter @motionscript/sdk test
```

Its tests cover the Theme format (`src/tests/theme.test.ts`, which also
validates the CLI's built-in themes against the schema, `theme-rules.test.ts`
and `theme-interchange.test.ts`) and the `/v1` paths;
core's parity test guards the rest.

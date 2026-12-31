# @motionscript/math

Formulas for [Motion Script](https://motionscript.dev): the `Latex` node, which
draws TeX as glyph paths that morph from one formula into another, and
`Formulas`, which typesets inside a component of your own.

Graphs, plots, braces and 3D surfaces are the math kit, source you copy into a
project with `motionscript add math`. It typesets its labels with this package.

Hand the package's nodes to the engine through your project entry's `nodes`, and
any document that engine opens can name `latex`:

```ts
// src/project.ts
import { NODES } from '@motionscript/math';

export const nodes = NODES;
```

## Exports

| Entry | Holds |
| --- | --- |
| `@motionscript/math` | The public surface: `Latex`, `Formulas`, `NODES` and `loadMathJax`. A name leaves it only after a deprecation, in the next major |
| `@motionscript/math/v1` | The same names as the root. A custom component imports this path, so a later major keeps it linking; the bare path follows the latest API. |
| `@motionscript/math/kit` | Everything (`src/unstable.ts`), the typesetting helpers included. **Unstable**: any release may change it |
| `@motionscript/math/tex` | The node's module: `Latex`, `TEX_NODES` and its helpers |

## Latex

```ts
import type { CompositionDocument } from '@motionscript/sdk';

export default {
  kind: 'composition',
  nodes: [
    { id: 'eq', type: 'latex', parentId: null, layerOrder: 0,
      props: { latex: 'a^2 + b^2 = c^2', fontSize: 64, fill: 'white' } },
  ],
  commands: [
    { id: 'solve', type: 'morphTo', targetId: 'eq', at: 0, duration: 1.2,
      args: { latex: 'c = \\sqrt{a^2 + b^2}' } },
  ],
} satisfies CompositionDocument;
```

- **`Latex`** node, a component that draws a formula as fillable, strokable
  glyph paths. Set `latex` to the TeX source and `fontSize` to scale it; `fill`,
  `stroke`, `shadow`, and `padding` work like any other shape.
- **Formula morphing**: `morphTo` (or any `to` that names `latex`) interpolates each
  glyph between the current and target formula, matching tokens that persist,
  fading out tokens that leave, and fading in tokens that arrive. A persisting
  glyph is carried by its geometry, so one that changes size on the way — the
  `2` of `b^2` becoming the `2` of `2a`, or a symbol dropping into a `\frac` —
  grows or shrinks across the transition instead of snapping. The hugging box
  resizes smoothly along with it.
- **Parts**: every piece of the source is a part, named by that source
  (`a^2`, `\frac{d}{dx}`, or neighbours that spell it together). `partFills`
  and `partFillTo` paint one with any paint, `Formulas.partBounds(node, part)` says where it is,
  and a morph carries a term both formulas write as one, with its fill.
- **`written`** writes the formula on glyph by glyph, each outlined and then
  filled; `writeTo` animates it. It is how a formula appears, so a formula has
  no outline trim (`start`, `end`, `progressTo`).
- **A matrix** is a `bmatrix`, `pmatrix`, `vmatrix`… in the source. Each entry is a part.
- **`buildLatexPath(latex, fontSize)`** (from `/kit`), the underlying helper that turns TeX
  into positioned `LatexToken` glyph paths plus intrinsic size and bounds, for
  callers that want the geometry directly.

TeX is parsed through MathJax with the `base`, `ams`, `boldsymbol`,
`newcommand`, `cancel`, `color`, `mhchem`, `physics`, `bbox`, and `mathtools`
packages enabled, and mhchem's arrows drawn from its font extension. `\cancel`'s
strikes and `\boxed`'s frame are drawn as the band their stroke covers. Rendering
is synchronous.

A formula MathJax cannot typeset (`\frac{a`, `\fra`, a stray `{`, or `\require`,
since only the packages above are loaded) throws a `LatexError` from
`buildLatexPath`, and from a `Latex` node that holds it whenever it is laid out
(a document holding one fails to build). The error carries the `latex` source and MathJax's `reason`. It is the same
in a browser and in Node; nothing is drawn in place of the formula. So is a
formula with a character only a font file this package leaves out has (`\checkmark`,
Greek or Hebrew text, `\textsf{é}`): its `reason` names the character and the file.
A character no MathJax font has at all (Chinese, Arabic) is left out of the drawing.

This package is written against [`@motionscript/sdk`](https://github.com/motionscript-dev/motionscript/tree/main/packages/sdk), which it
takes as a peer dependency, and renders through whatever backend draws the
scene, such as [`@motionscript/browser`](https://github.com/motionscript-dev/motionscript/tree/main/packages/browser).

## Formulas in a component of your own

```ts
import { Formulas } from '@motionscript/math/v1';
```

- **`Formulas.load(loader, formulas)`**, for the component's `load`: the
  typesetter, and the font files each formula needs, before anything is laid out.
- **`Formulas.typeset(latex, fontSize)`**: the formula as outlines. `null` when it
  cannot be typeset, `undefined` while its fonts are on their way.
- **`Formulas.is(node)`**: whether a node draws a formula, so its terms can be
  asked for.
- **`Formulas.partBounds(node, part, occurrence?)`**: the box of a term in a
  formula node, y-up from its centre; `null` when it has no such term.
  `occurrence` counts from 1.

## Morphing, fills and what the host supplies

- **`morphTo({ latex })` is the document command, and every `to` of `latex` is a morph.**
  Mid-tween `latex` holds both ends, a
  `Morph`, and the glyphs are drawn that far between them, so a seek to any time
  draws the morph there. A `to` of `fontSize` alone sets the formula again at
  each size. A morph reads its from-state on its **first evaluation**, not when
  the command is built, so two morphs in sequence start the second from the
  first's end.
- **Glyphs match by key.** A token's key is the character its MathJax glyph id
  decodes to (a mathematical italic `𝑥` is not `x`); a rule or fraction bar is
  `__rect_N`, a strike `__line_N` and a bare path `__path_N`, and those never match. `defaultLatexMorph`
  pairs keys greedily in order, fades deleted tokens over the first half and added
  ones over the second. A custom `morph` (`LatexStrategies`) replaces it, for a
  node built on the typeset helpers, which take it as an argument
  (`formulaFrame(source, fontSize, partFills, morph)`); a document cannot set it.
- **`partFillTo` without a `fill`** paints the part in the theme's `accent`.
- **A `latex` row needs a `fill` or a `stroke` to draw anything**; `fill` defaults
  to none. The formula is typeset in display style, so double each backslash inside
  a JSON string.
- **MathJax loads only for a scene that typesets.** It and its default font,
  including the `\mathbb`, `\mathcal`, `\mathfrak`, `\mathscr`, `\mathsf` and
  `\mathtt` ranges, are bundled in a module of their own that `loadMathJax()`
  imports once. A `latex`, and a component whose `load` calls `Formulas.load`,
  declares the
  `math:mathjax` loader (`MATHJAX_LOADER`), which the host waits for before
  layout; a scene with no formula never loads it. Until it is there a formula
  draws nothing and is asked again. Code that typesets outside a scene (a tool, a
  test) awaits `loadMathJax()` first: `buildLatexPath` throws `LatexNotLoaded`
  before then, and `latexPartNames` answers with nothing.
- **Accented Latin and Cyrillic text load per formula.** Their font files (upright,
  bold, italic and bold italic Latin, and Cyrillic: about 2.3 MB, 0.66 MB
  gzipped) are modules of their own, imported only when a formula has a letter in
  one. Each formula also declares `loadLatex(latex)` under
  `latexLoaderKey(latex)`, which loads MathJax and whatever files it needs and
  typesets it, so a host that waits for its loaders draws it whole. Typeset before
  then, it throws `LatexFontsLoading` (a `LatexNotLoaded`, so it draws nothing and
  is asked again) until the file is in: MathJax would otherwise leave the letter
  out.
- **Module state is shared per process**: one MathJax document, and two LRU memos
  (typeset geometry by formula, 128 entries; paths by size and formula, 64).
  Importing the module registers MathJax's HTML handler, with the DOM-free adaptor
  when there is no `window` or `document`.
- **A copy of `latex` takes only `tex/node.ts`** (`registry.json`); typesetting, the
  morph and the drawing (`tex/typeset.ts`) stay in this package behind `src/unstable.ts`.

## Usage

```bash
npm install @motionscript/math @motionscript/sdk
```

See the [docs](https://motionscript.dev/docs) for the full feature set and API
reference.

## Development

From the monorepo root:

```bash
pnpm --filter @motionscript/math build
pnpm --filter @motionscript/math test
```

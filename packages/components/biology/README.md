# @motionscript/biology

Biology for [Motion Script](https://motionscript.dev), in 3D scenes: `MacroMolecule`, a protein, RNA,
a complex or a whole virus from its measured atoms; `DnaHelix`, a double helix from a typed sequence;
and `SmallMolecule`, anything from oxygen to penicillin by name. Hand `NODES` to the engine through your
project entry, and a document can name `macroMolecule`, `dnaHelix` and `smallMolecule`:

```ts
// src/project.ts
import { NODES, bioRegistry, bioUrlSource } from '@motionscript/biology';

bioRegistry.use(bioUrlSource('https://data.example.com/bio'));

export const nodes = NODES;
```

`macroMolecule` and `smallMolecule` draw nothing until a source of molecules is registered; `dnaHelix`
needs none. Docs: [MacroMolecule](https://motionscript.dev/docs/components/biology/macro-molecule),
[DnaHelix](https://motionscript.dev/docs/components/biology/dna-helix),
[SmallMolecule](https://motionscript.dev/docs/components/biology/small-molecule).

This package is written against [`@motionscript/sdk`](https://github.com/motionscript-dev/motionscript/tree/main/packages/sdk),
which it takes as a peer dependency.

## Install

```bash
npm install @motionscript/biology @motionscript/sdk
```

| Entry | What |
| --- | --- |
| `@motionscript/biology` | The public surface: the three nodes, `NODES`, and the sources (`bioRegistry`, `bioUrlSource`, `bioLoaderSource`, `rcsbSource`, `BioSource`, `BioIndex`). |
| `@motionscript/biology/v2` | The same names as of v2. A custom component imports this path, so a later major keeps it linking. |
| `@motionscript/biology/v1` | The same, for components written for engine 1. |
| `@motionscript/biology/kit` | Everything (`src/unstable.ts`): the file readers, the catalogue, the geometry and the shaders. **Unstable**: any release may change it. |
| `@motionscript/biology/data/*` | The molecules the package ships (see [The data](#the-data)). |

## What holds for all three

- **One scene unit is one nanometre**, so molecules in one scene are their true sizes beside each other.
  Fit one to the picture with the camera's `distance` or the node's `scale`.
- **The look is ink**: a flat colour, an outline (`stroke`, in pixels of a 1080-line picture whatever the
  zoom) and shade in printed dots. `shading: "soft"` is matte clay and `"flat"` is colour alone. The dots
  take the outline's colour. They fall away from the scene's main light, so give the scene one.
  A theme's `finish` takes the place of `shading`; the outline stays the node's own `stroke`.
- **Chain colours follow the theme** (`series-1`…) and `highlightFill` its `accent`. The ink does not:
  a dark theme's `ink` is light, and shade is dark on any ground.
- **Everything moves on the GPU.** A molecule's tables are built once and kept; a tween only changes the
  numbers beside them. Building takes from 10 ms to 0.6 s (a human ribosome) the first time it is drawn.

## Sources

```ts
import { bioLoaderSource, bioRegistry, bioUrlSource, rcsbSource } from '@motionscript/biology';

bioRegistry.use(bioUrlSource('/bio'));                       // serves the contents of @motionscript/biology/data
bioRegistry.use(bioLoaderSource((key) => bucket.read(key))); // text, bytes or parsed JSON
bioRegistry.use(rcsbSource());                               // any of the Protein Data Bank's entries, live
bioRegistry.define({ spike: await file.text() });            // a .cif, .pdb or .sdf file's text
```

- **A node asks for one file, by key**: `v1/structures/2DN2`, `v1/compounds/CFF`. `bioUrlSource(base)`
  fetches `<base>/<key>.json`; a function in its place maps a key to any URL. `v1/index` lists what there
  is, for a picker (`bioRegistry.index()`).
- **Sources are asked in the order registered; the first with the file wins.** `null` (404 or 400 over
  HTTP) means "not here", a throw means "could not tell" and is tried again by the next load. A definition
  wins over every source.
- **A source may answer with a raw file** (mmCIF, PDB, SDF) in place of this package's JSON. The JSON is
  smaller (hemoglobin is 64 KB against 940) and already turned to face the camera.
- **`rcsbSource` is never on by itself**: a render would then depend on someone else's servers.
- A name is a code in any case or one of the catalogue's names (`src/data/catalogue.ts`).

## The data

`data/v1/` holds 32 structures and 78 compounds, 5.8 MB, converted from the Protein Data Bank (CC0; see
`CREDITS.md`). To make files for your own storage:

```bash
pnpm --filter @motionscript/biology build
node scripts/generate.mjs --only 1ABC,4HHB --compounds VIT --out ../bio-upload
```

Upload the folder as it is and point `bioUrlSource` at it. `--out` alone writes the whole catalogue there.

`pnpm --filter @motionscript/biology generate` rewrites the package's own data from the catalogue, and
refuses a download that differs from `sources.lock.json` unless `--update-lock` is given. The result is
committed, because the archive corrects its files in place: an old one cannot be fetched again. `verify`
(run by `prepack`) reads every file with the package's own code.

What conversion does to a structure:

- Water, hydrogens and what the sample was kept in (buffers, glycerol, loose salt) are left out. An ion a
  protein holds stays; sodium, magnesium, potassium and manganese beside RNA or DNA do not.
- Only the first model and the first biological assembly are kept. A virus is one repeated piece and
  where its copies stand (`copies`), never written out.
- It is centred and turned so its widest side faces the camera. One that another becomes (`like` in the
  catalogue: hemoglobin with and without oxygen, the two spikes) is laid over the first instead.
- Over 60,000 atoms, only what a ribbon and one bead a residue need is kept (`detail: "trace"`).

## Adding a molecule to the catalogue

Add it to `src/data/catalogue.ts`, then `build`, `generate --update-lock` and `verify`. Read the line
`generate` prints: the dictionary's own name stands beside yours, and a three-letter code guessed from
memory is often another compound.

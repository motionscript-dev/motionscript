---
"@motionscript/biology": minor
"@motionscript/cli": minor
"@motionscript/renderer": minor
"@motionscript/renderer-native": minor
---

A biology kit, `@motionscript/biology`, with three nodes for 3D scenes. `macroMolecule` draws a protein, RNA, a complex or a whole virus from its measured atoms, by Protein Data Bank code or name: as a ribbon or every atom (`atomsTo`), its chains moving apart (`apartTo`), cut open (`openTo`), parts picked out, and bending into another shape of itself (`morphTo`). `dnaHelix` builds a double helix from a typed sequence, and twists, unzips, cuts and grows it. `smallMolecule` draws a compound by name, as balls and sticks or full-size atoms, and changes it into another. All three are shaded in printed ink with an outline by default. The kit ships 32 structures and 78 compounds, reads `.cif`, `.pdb` and `.sdf` files, and fetches only what a node needs from wherever a host registers (`bioRegistry.use(bioUrlSource(…))`).

The CLI registers the kit and its molecules, reads a project's own from `public/bio/`, and `check` names each molecule it cannot find.

Surface shaders gain `to_camera(world)`, the direction from a point to the camera, and `to_world(local)` and `to_local(world)`, which place a point through the mesh's own transform. A shader that declares a function of one of these names keeps its own.

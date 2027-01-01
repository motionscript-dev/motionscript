# Programs of the 3D materials

Every material of the renderer is one WGSL module (`crates/render3d/src/shaders/mesh`), of which each pipeline gets the part it runs:
`Switches` says what its materials have, and `trimmed.rs` writes the module without the rest. This page is how that is split into
programs, and why so.

## What a compile costs

Chrome on an RTX 5070 Ti and a Ryzen 9700X, Direct3D 12, the driver's cache kept from knowing the code: processor time of
the GPU process for one pipeline alone, the least of seven rounds. With other work on the machine all of it takes two to three times as
long.

| Pipeline | Before | Without what it never runs |
|---|---|---|
| a plain lit box, no shadow | 393 ms | 127 ms |
| a bottle with a coat, in shadow | 2300 ms | 419 ms |
| a depth alone | about 300 ms | about 35 ms |

A pipeline's time goes with how much code is left in it, evenly: no single line of it is slow. What it never ran was more than half:

- moving vertices by a noise or a picture (`displaced`), behind a run-time flag in every vertex stage, a third to a half of a plain box;
- noise in the fragment, pictures projected from three sides, toon and the ground;
- a sheen, a film and brushing wherever there was a coat or glass.

What is left of a plain box is 40 ms for its vertices and what any pipeline costs, 40 ms for what the surface is, 50 ms for its light.
The shadow filter is 255 ms more: its two loops of 16 samples are written out one after the other. It is the one part that keeps a
material in shadow over 300 ms.

## Two ways

**A. A pass of its own for what of each light arrives,** read by the material. It takes the filter out of every material: 163 ms for the
bottle, and 250 ms once for the pass. But the filter asks for the face and the normal of what is lit, so the pass draws the meshes once more, into a
multisampled picture. Measured, that doubles what the geometry costs (`one pass / with one for shadows`):

| | 100 thousand triangles | 2 million | 8 million |
|---|---|---|---|
| 1920x1080 | 0.08 / 0.15 ms | 0.33 / 0.63 ms | 1.07 / 2.13 ms |
| 3840x2160 | 0.20 / 0.40 ms | 0.59 / 1.10 ms | 1.37 / 2.66 ms |

A pixel shared by two surfaces would have to tell whose light it reads, a 4K frame carries 127 MB more, and what is blended,
of glass or in the wide view can't read it, so the filter would stay in those materials.

**B. Programs that hold only what they run.** Every material keeps one pass and its picture; nothing is added to a frame.

B it is: it costs a frame nothing, and materials in shadow that differ in values pay for the filter once. A would come back if materials
in shadow by the dozen were still slow to come in; `find_shadows` and `seen_by` are where it would go.

## How it is split

A program is a module, its switches and its entry points. A switch is *what a material has*, never how much of it, so
materials that differ in values share a program, and a value that moves never makes a new one.

| Switch | On for |
|---|---|
| `LIT`, `TOON`, `GROUND` | the kind of light it takes; none of them: unlit, a normal, a depth, the background |
| `MOVED` | heights that move its vertices |
| `PICTURED`, `COLORED` | any picture, and colours of its mesh or its copies: without them a vertex hands on neither its uv nor a colour |
| `MAPPED`, `NOISY`, `PROJECTED`, `BROKEN` | pictures beside its colour's, a noise, pictures from three sides, a hidden repeat |
| `COATED`, `GLASSY`, `SHEENED`, `BRUSHED`, `FILMED`, `SCATTER` | each part of its light by itself |
| `STACKED`, `RICH`, `WORN`, `MASKED` | layers on it: any, with more than a colour, on edges or on top, and under many masks or an author's |
| `SHADOWS`, `AREA`, `REFLECTIONS`, `CUTS`, `COPIES`, `CLUSTERED` | what the frame and the draw do |

- **Blended and glass** surfaces are the same program with another blend state, or with `GLASSY`: they read the scene behind them as before.
- **Layered** ones have the parts that any of their layers has (`MaterialDesc::has`).
- **Toon and unlit** ones no longer carry the lit surface's code, nor it theirs.
- **An author's shader** is hooked into the same module, with the same switches. The browser first reads it with only what of the module
  runs it (`trimmed::checkable`), a fifth of the whole. Where it moves and cuts nothing, its depth is laid down by the renderer's own
  program (`Program::first`).
- **Between the stages** goes only what the fragment reads: `trimmed.rs` takes the other members out of `VsOut`, with the lines that fill
  them. A plain box hands on five of fifteen, a depth alone none.
- **The text** a browser is given has no comments and no declaration that nothing reaches: 32 KB of 104 for a plain box, 4 of 71 for a depth.

Nothing waits for more than its frame needs. The page asks for a program when there is room to compile it (`begin3d`), what a frame
waits for before what is only known to come, the longest first. A browser reads modules one after the other, so asking for 100 at
once held up the first of them for 4.5 s. `Ahead::programs` names those of a clip before it is drawn.

Tried and left out:

- *The filter's 16 samples kept as a loop*, by a count the compiler can't know: 419 to 352 ms, and every frame pays for a loop it had
  written out.
- *An author's number literals as parameters*, so that shaders that differ in numbers share a program: a literal can be an array's
  length, a loop's end or part of a `const`, and what a frame then draws depends on finding out which.

## What came of it

The same machine, Chrome, nothing in the driver's cache, before and after turn about; the time that went by, the least of three rounds:

| | Before | After |
|---|---|---|
| one lit box: first frame | 965 ms | 580 ms |
| its longest pipeline | 548 ms | 167 ms |
| 200 statues, one material: first frame | 1043 ms | 648 ms |
| 50 author's shaders that come in while it plays | 2060 ms | 1410 ms |
| a bottle with a coat, in shadow: first frame | 1791 ms | 1069 ms |
| its longest pipeline | 1316 ms | 608 ms |

A frame takes as long as before, or a little less.

### Natively on Direct3D 12

wgpu picks Vulkan on this card, where the driver compiles. On D3D12, and always in software on Windows (WARP), FXC does, far slower. A cup
with a coat between two soft boxes, 640x360, the whole command (`motionscript still`):

| | Before the split | Now |
|---|---|---|
| in software | 38 s, and the cup black | 15 s |
| the card on D3D12 | 30 s | 9 s |
| the card on Vulkan | 1.5 s | 1.5 s |

- WARP fails on a surface's shader that is too long: black, or it draws for minutes without an end. Seen at 7100 instructions of FXC's and at
  8700, never up to 6300. It is not the shader: the card draws the same one right on D3D12, and WARP still didn't end with the source's open
  loops on a count. The cup's is 3700 now. A coat in the light of a soft box with moved vertices, noise, pictures from three sides, a hidden
  repeat and cuts, all on one surface, is still too long for it; either half of them is not.
- A soft box's rays (`panel_rays`) were written out six times: once for each of three calls, and all again in `light_shadow`, which a lit surface
  never asks for a soft box. Once now.
- wgpu counts the turns of every loop, lest one never ends: over a third of FXC's time. The renderer's end by themselves and an
  author's are on a budget, so theirs go without (`module_of` in `programs.rs`).

## Where a ray meets it

A ray sees a thing by its own scripts: surface, masks and lighting. A compute pass follows the rays (`tree.rs` makes the trees on the CPU,
`mesh/trace.wgsl` goes through them) and writes for each pixel which triangle of which copy was met; `Into::Hit` and `Into::HitMatt` are
the pipelines that shade those (`mesh/hit.wgsl`, `HIT`).

- **A thing is drawn once**, over the 8 by 8 tiles it was met in, and its fragment gives up where the pixel met another. So the cost is in
  pixels and hardly in materials: 1.41 ms for a mirror over all of 1080p with one material, 1.42 with 20, 1.48 with 64 (RTX 5070 Ti).
- **Rays that scatter** meet all things in every tile, and that costs ten times as much (15 ms). What only wants the light a place sends
  reads it from spots on the surfaces, whose light and colour the same scripts say as if matt (`fs_hit_matt`): see
  [Bounced light by rays](docs-3d-renderer.md#bounced-light-by-rays).
- **The view a script is told** is the ray's (`seen_from`, `seen_along`), not the camera's.
- **The bindings** 12 and 13 of the frame are in these pipelines' own layout, so that every other keeps the storage buffers it had.

## Where an author's light goes

`shaders/mesh/author.wgsl` has a function for each step a script may take over, called from one place in the module, and a switch that turns
it on (`RESPONDS`, `BOUNCES`, `RELIT`, `SHINES`, `SHADES`; a mask's is `MASKED`). In the renderer's own programs all are off and gone.

- **A script is compiled alone first**, as a whole program: the module with the script's own part after it (`user_shader3d.rs`,
  `KIND_LIGHTING`). That is where its mistakes are found, once, whatever wears it.
- **A material with several scripts**, a surface of its own and the scene's lighting, is joined from those (`parts.rs`): the first's module, with
  each other one's own part in it, its names and bindings changed so that none meets another's. `Program3D::with` keeps what was joined.
- **The scene's lights** go into every program that is lit, after its own: two of one source are one script (`Uses`), and `LightU.info` says which
  script a light has, `color.w` and `ground.w` where its values are. A light is then a number in a uniform, so lights that move, or trade
  places, compile nothing.
- **A material's masks** come before those, the same way (`MaterialDesc::gather_masks`): a mask's row in the stack says which script it is and
  where its values are.
- **What each is given** is a uniform of its own, staged once a frame for all that share it: its clock and its `Params`, for a light's 16 times
  over and for a mask's 8. A number that moves compiles nothing.
- **Passes that ask nothing of light** (depth, shadows, what is under the pointer) draw with the renderer's own programs (`Item::shader`).
- **Pictures** a material has take places of the 16 a stage is sure of: a program binds those its material reads and no more
  (`PipeKey::slots`), and one that would need more is refused with a word on it.

| Hook | Place |
|---|---|
| `fn mask` | `author_mask`, in `plain_mask` (`stack.wgsl`): once a mask, and twice more a pixel off to each side where its layer has a height |
| `fn light` | `author_light`, in `incident_light` (`light.wgsl`): which way a light comes from, and its colour there |
| `fn shadow` | `author_shadow`, in `shaded`: once a light, after `find_shadows` has its shadow. What is left goes to `seen_by`, its colour to `shade_hue` |
| `fn respond` | `author_respond`, in the loop over lights of `shade_fragment`: soft boxes and a studio's panels are in it too then |
| `fn bounce` | `author_bounce`, where `shade_fragment` has the light from around with what is near taken off and given back |
| `fn lighting` | `author_lighting`, at the same place, with every light's shadow found before it |
| `fn tone` | in place of `tone_map` in the end of a frame (`hooks::toned` over `present.part.txt`): a program of its own (`Stage::End`), whose inputs are group 1 |

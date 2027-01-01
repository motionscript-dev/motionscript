# @motionscript/cli

The `motionscript` command: start, check and render a [Motion Script](https://motionscript.dev)
video from a terminal or a coding agent, with no editor and no browser. Frames are
drawn on the machine's GPU by [`@motionscript/server`](../server); video is encoded
by your own ffmpeg.

```bash
npx @motionscript/cli init my-video        # video.json and public/
cd my-video
npx @motionscript/cli check                # what a render would trip on
npx @motionscript/cli still --at first,1s,last
npx @motionscript/cli render               # out/my-video.mp4
```

Every command takes `--json` (one JSON value on stdout, on one line; progress and warnings on
stderr; exit code 1 on failure, with `{ "error": { code, message, fix } }`) and
`--cwd <dir>`. A command that draws exits with 3 when its files are written but an object is missing from
them, a solid with a wrong step say: the text ends with `NOT COMPLETE` and what is missing, `--json` has
`complete: false` and `notDrawn: [{ nodeId, lacks: "object" | "detail", message }]`. Where only a detail is
missing it says so and exits with 0. `motionscript --help` lists every command and its options, `motionscript <command> --help` one of them with examples.

| Command | Does |
| --- | --- |
| `init [dir]` | `video.json` (a one-scene project document), `public/`, `.gitignore`. `--size 1920x1080\|landscape\|short\|square`, `--fps`, `--duration`, `--name`, `--force`. `--code` makes a package whose `src/project.ts` can add node types of its own, and installs it. `init --component "<Name>"` starts `components/<slug>/node.tsx` in a document project; with `--3d` it is a 3D one, a solid with its materials, and `<slug>.json` beside `video.json` is a scene with a stage and lights to see it in. `--theme <id\|auto\|path>` starts it in a theme (see Themes): a built-in id, `auto` (the least recently used built-in among those `--tag` matches) or a path to a `.theme.json`. The theme's file assets (logos, stings, textures named by a path beside the `.theme.json`) are copied into `public/themes/<id>/`. Its fonts are copied into `public/fonts/` from the machine's font cache (`$MOTIONSCRIPT_HOME/fonts/`), fetched into it first; `--no-install` uses only what is cached, and each font's fallback stands in for the rest. |
| `doctor` | Node, the renderer build, the GPU adapter, ffmpeg and ffprobe, the audio mixer, each with the fix for this OS; the project here; the registered editors. Exit 1 when stills cannot render. `--json` is a summary: `{ version, ok, stills, video, node, gpu, ffmpeg, problems: [{ what, fix }], editors: [{ id, name, installed, running, ready, workspace }] }` (`workspace` is `{ id, name }` or `null`); `--verbose` adds every probe's full report, the project and the editor files. |
| `nodes [type]` | Every node type a document may name, with its commands (a component's with `origin: "components/<slug>"`); with a type, its props (the starting state), each command's arguments, and for 3D how each kind of light, lighting, post pass, fog, sky, layer and material is written, with its fields (`values`). Under `--json` a type lists only what it adds to its `base` (`node2d`, `node3d` or `audio`: the position, transform, layout and timing props and commands every node of that kind shares), plus any shared prop it describes differently; a chart style's presets are listed by name. `nodes --json` and `nodes base --json` give each base once. `--all` gives the whole of each type, as the plain output does. |
| `kits [words\|part]` | The Library kits: finished components, materials, looks and files Motionscript hosts for anyone to use, with no account. Without an argument, each kit and its parts. With words, the parts that answer them, one list per argument (`kits "truss bridge" "river"`), each with its look, what it is and is not good for, its commands, a picture on disk and, where this project has it, `alreadyHere`. With a part's id, its props and commands, or its value and what that is used as. |
| `add <part\|kit\|address>…` | Copies kit parts into this project: ours by id (`architecture/trussBridge`, or `architecture` for all of it), anyone's from a public repository (`github:owner/repo/part#tag`) or a website (`https://…/kit.json#part`). See Library kits. `--yes` answers the question a kit that is not ours asks. |
| `update [kit\|address]…` | The newest version of what `add` copied. It shows every file's change first; `--yes` replaces what nobody edited here, and an edited file is kept unless `--force`. |
| `kit check [dir]` | Checks a kit you made against the rules ours are held to and draws every part to `out/kit/`. `--pack` lists its files in `kit.json`, which a kit on a website needs. |
| `check [file]` | Problems in the theme the document was compiled from (its `themeSource`: the project's `themes/<id>.theme.json`, else the built-in), a theme revision newer than the one compiled, a theme asset missing from `public/themes/<id>/`, and the theme's rules (see Themes), as warnings. Node types and commands the engine cannot build, structural errors, files missing from `public/` (one that only a component names too, by its file and line), undeclared fonts and missing italics, `path` data drawn at pixel scale, map nodes with no map data, `to`/`set` where a named command says it better, alignments that are not one of the nine names, `moveTo` paths in unit-box units, 3D values that no longer exist or are misspelled (left out, with what to write instead, as warnings), and each component's compile errors (by file and line) and design-rule warnings, including a `render` that never draws. Then where nodes land once each command settles and halfway through each track, as warnings: a node more than 2% off the frame (not a ground or whatever else of a 3D stage goes on past the picture), text outside the 5% title-safe margin, text on top of text or across the edge of a large node, text spilling out of its own box, and a track where nothing moves for more than 2.5 s: no command running (each loop pass counted, an unlimited loop to the clip's end) and no video playing, the last track's final 1.5 s left to its end card; and what those frames could not draw as written: a solid with a wrong step (named as it was built, with the field), a `parts` name nothing has, a shader that does not compile, an object that is missing being an error (`--no-layout` skips this). `--motion` also renders the timeline at 160 px wide, ten samples a second, and warns where the picture itself holds for more than 2.5 s, which the commands miss when a drift runs under the whole clip: a sample counts as still when some frame 0.7 to 1.3 s before it looks the same (no 8 px tile's mean luma moved by 18 or more), so a slow drift or a pulse reads as still and a 0.4 s entrance does not. It adds a few seconds (about 4.5 s for a 30 s clip on a fast GPU), so it is off by default. Exit 1 on an error. |
| `still [file]` | PNGs of frames: `--at first,mid,last,90,2.5s` (a whole number is a frame, a decimal or `s` a time), `--scale` (default 0.5), `--out` (default `out/stills`). `--transparent` keeps what is see-through instead of putting black behind it. `--theme a,b,c` (ids or paths) renders the frame (`--at`, default `mid`) under each theme into `out/theme-frames/<id>.png`, each set in its own families from the font cache (fetched into it unless `--no-install`, never into `public/`). |
| `filmstrip [file]` | Contact sheets of the timeline, each frame labelled with its number and time: every `--every` seconds (default 0.5), each track's first and last frame, and the frame each command settles on. `--from`/`--to` (`2.5s` or `90f`), `--scale` (default 0.2), `--cols` (default 4, six rows a sheet), `--out` (default `out/filmstrip`). `--json` gives `{ sheets: [{ file, cells: [{ frame, time, track, reason, x, y, w, h }] }] }`. |
| `import <url\|page.html\|Component.tsx> [file]` | Web UI as a scene of editable layers with its own CSS motion, laid out by the Chrome, Edge or Chromium on this machine (`MOTIONSCRIPT_CHROME` names another). `--steps` plays the UI: a JSON array or file of `{action, target, text, amount}` (`click`, `hover`, `type`, `press`, `scroll`, `wait`; `target` a CSS selector or `text=Label`). `--selector`, `--export`, `--css`, `--dark`, `--no-cursor`, `--scale`, `--name` (the same name replaces the scene), `--at`. Writes `public/fonts/`, `public/ui/<name>/` and the browser's own pictures to `out/import/<name>/`. |
| `render [file]` | The video: `--out` (`.mp4` or `.webm`, or `.png` for a picture of every frame: `out/title.png` gives `out/title-0000.png` and on, with no sound). `--transparent` keeps what is see-through instead of putting black behind it, in a `.webm` (VP9 with an alpha channel, encoded by the CPU) or the pictures. `--codec avc\|hevc\|av1\|vp9`, `--quality high\|standard`, `--scale`. `--bitrate 70M` (or `800k`, or bits a second) sets the bitrate itself, in place of `--quality`: `12M` for a smaller file, or more than the usual (50 Mbps at 1080p30, of which a calm picture takes a fraction) where everything moves, as in a field of grass. `--samples 16` averages that many draws into each frame, where its scenes ask for fewer themselves. `still` takes it too, and smooths the shadow of a `softBox` without being asked; `--samples 1` draws it once, faster and grainy. |
| `review [file]` | A 3D stage's model on one sheet, about 1,130 px wide: front, back, left, right, top, bottom and three-quarter in plain clay with its edges drawn in, and its wireframe, framed by the model's bounds, with its size. The six flat views share one scale (`pixelsPerUnit`). A ground or backdrop (a thin sheet across most of the scene) is left out and reported; `--backdrop` keeps it. `--stage <id>` when the frame has several, `--component <key>` for one 3D component with no document needed, `--at` (default `last`), `--node a,b` for only those nodes, `--hide a,b`, `--real` for the model's own materials, `--target 0,1,0` and `--span 2` for a close-up, `--scale` (1), `--out` (default `out/review/<name>.png`), `--glb model.glb` for the model's meshes too, each named part with a material of its own. |
| `camera <points.json>` | The cameras photos were taken from and the places of what is marked in them, found together. One photo: `{ "size": [1600, 1200], "points": [{ "name": "left ear", "pixel": [412, 288], "at": [-0.04, 0.22, 0] }, …], "relations": [{ "mirrored": ["left ear", "right ear"] }, { "ground": ["left paw"] }] }`, pixels from the photo's top left, `at` a guess in the stage's units (`"within"` says how far off it may be, 0 for exact, on a point or for all). Two to six photos: `"photos": [{ "name": "front", "file": "front.jpg" }, …]` and `"pixels": { "front": [x, y], "side": [x, y] }` for each point, which then needs no `at`; one `{ "distance": 0.24, "between": ["left ear", "left paw"] }` gives the size. Relations: `mirrored`, `middle`, `ground`, `above`, `level`, `line`, `plane`, `distance`, and `nearer` (`{ "nearer": ["left paw", "right paw"], "photo": "front" }`, the first being nearer the camera). A photo may also have `fov`, `crop` (`true`, or the whole picture's size and `x`, `y`), `from` (`"front"`, `"left"`, … or `{ "orbit", "elevation" }`), `lines` (`{ "from", "to", "along": "y" }` for an upright edge) and `circles` (a level rim: `{ "pixels": [five or more], "center", "radius" }`); the file `sameLens`, `turntable`, `level` and `measure` (pairs to say the distance of). `places` reads more off the solved photos: `{ "name": "sill left", "photo": "front", "pixel": [388, 610], "on": { "z": "wall corner" } }` is where that pixel is, given what it lies on (`"ground"`, `"middle"`, `{ "y": 0.9 }`, `{ "plane": ["a", "b", "c"] }`, `{ "beside": "a" }` for as far from the camera as `a`, `{ "distance": 0.3, "from": "a" }`), and `{ "name": "back corner", "at": [x, y, z] }` which pixel each photo has it at; both may stand in `measure`, for the width of a window or the thickness of a leg seen in one photo. `--size` or `--reference <photo>` gives the only photo's size, `--fov` its lens, `--level` no roll. Writes `<name>.camera.json` (`--out`): each camera, also as a stage's props, every place and size with how far off it may be, what was said that the photos speak against, a photo that was flipped, marks that do not fit or look exchanged, and what would improve the answer most. Each photo may carry its `mask` or `outline`, and `hidden`, for `compare`; or `rough`, closed lines of 20 to 60 points round the subject and its holes, which is moved to the edges near it and written as the `outline` (`--photo front` draws both over the photo).<br>`camera <photo> --region x,y,width,height` instead writes that part of a picture enlarged under lines labelled with the photo's own pixels, to mark points by (`--out`, default `out/look/<name>.png`); `camera <points.json> --photo front` does so with the marks drawn in. `--region "door:100,200,300,400 sill:120,610,80,40"` puts up to 12 parts on one sheet, each over its name. Mark printed corners and cracks first, and everything twice. |
| `compare [file] --reference <photo>` | The photo, the 3D stage's render, and the model's outline over the photo, cut to the subject (`--region all`, or `x,y,width,height` in the photo's pixels for a closer look). `--camera <file>` takes what `camera` wrote (or a stage's props as JSON); without it the stage's own camera is used. When that file names its photos' `file` and `mask` or `outline`, `--reference` can be left out: every photo gets a sheet and all of them one list of changes; `--photo <name,name>` picks some. `--mask <picture>` (the subject white on black, or cut out; or a `.json` with it traced in the photo's pixels, `{ "outline": [[[412, 288], [640, 290], …]] }`) adds a fourth panel, the overlap score (intersection over union) and what to change about the model, biggest first: the node, the step or sculpture edit, how far and which way, with its number on the sheet. Where something else stands in front of the subject, a photo's `hidden` (closed lines in its pixels, or `[x, y, width, height]`; also beside `outline` in the `--mask` file) says so, and nothing is judged there. What is off about all of the model (too high, too large, turned) comes before its parts (`whole`), and a part or a hole the model lacks is said to be missing (`lacks`). A camera that `camera` solved stays where its marks put it. One written by hand is first moved a little to where the model fits best, and the answer says how much and the overlap before and after (`--no-fit` leaves it); a model that is wrong as a whole can hide in that. `--stage`, `--component`, `--at`, `--node`, `--hide`, `--backdrop` and `--scale` as for `review`; the answer says which frame, time and track that was. `--out` is a folder (default `out/compare`), with a sheet named like each photo; `--cols` sets the panels per row. |
| `form --camera <file>` | Finds a thing's form in 2 to 6 photos of it. `--camera` is what `camera` wrote, its photos with their `file`, their `outline` (or `mask`) and their `hidden`. What two photos or more show 15 to 30 degrees apart is measured; what is seen without being measured takes its form from light, outlines and what is around it; what no photo shows is guessed. The answer gives the share of each, the error against each outline, how far the cameras were corrected, and where another photo would bring most. Photos further than 48 degrees apart can't be compared: it says so and gives the body their outlines allow. Where all photos were taken from about one side, how deep it is stays open: without `--start` it is held to about its width, and the answer says so (`depthOpen`). It suits uneven surfaces with a grain, such as skin, bark and stone, best with `--start`; flat faces, clean curves and gloss it dents, so model those by hand. `--start <component or file.glb>` begins with a form of yours in the cameras' units, of closed parts: it is moved to the outlines, yields where photos measure and stays as you made it where they don't. `--body` stops at the body. `--detail x0,y0,z0,x1,y1,z1` is a box around one part, such as a head, given by two opposite corners in the cameras' units: it gets finer relief and half as many triangles again as the whole has, in the same closed form, without a seam. It writes `public/forms/<name>.glb` (`--triangles`, 150,000, with UVs and a normal picture for finer relief), `<name>.form.camera.json` beside the input, with the corrected cameras and outlines that `compare` and `wrap` need from then on, and a sheet (`--out`, default `out/form/<name>.png`) with photo, form, and in colour what is measured, only seen and guessed. Four photos of 3000 px take about 5 minutes and up to 2.5 GB, the body half a minute; progress goes to stderr. `--photo`, `--name` and `--scale` as for `compare`. |
| `wrap [file] --camera <file>` | Lays photos on the finished model: a component, a solid, a sculpture or a model file. `--camera` is what `camera` wrote, its photos with their `file`, their `mask` or `outline`, and their `hidden` (whatever stands in front of the subject and isn't named there lands on the model). Every spot takes its colour from the photos that see it, by how straight and how sharp, with a soft change between them and differences in brightness and tint evened out, also along the edge of what is `hidden`. Where photos disagree the answer says whether one is only darker there (shade: nothing to do) or shows something else, and on which parts. What no photo shows is made up from what is around it, and the answer says how much that is. The light the photos were taken in is taken out as far as the form explains it, which is about half of what is uneven; shine and small shadows stay. `--light 0` leaves it in, `--light 1` takes it out even where the form explains little. How bright a thing is by itself no photo says, so the model is made as bright in the light of its stage as in the photos: `brightness` in the printed lines, to change in another light. With `--component` that is the light the command shows a component in, without it the document's; a stage over twice as dim as the photos changes nothing. Of a document with several shots it takes the one whose last frame lights the model nearest as the photos do, and says which; `--at` names another moment. A part keeps its own roughness, `maps` (without their colour), `relief` and `emission`, and a part of `parts` that says no maps of its own goes without the whole model's (nails need not wrinkle as the skin does), and the answer names what cannot go under photos (`coat`, `sheen`, `subsurface`, …). What lets light through or is so smooth that it mirrors (`roughness` under 0.15) is left as it is, since a photo of it shows the room; `--only` and `--skip` name parts or nodes. `--relief <height>` lets light spots stand out over dark ones by that much, for bark, stone or plaster. It writes `public/wraps/<name>/color.jpg` (up to `--size`, 4096) and `map.png` and prints the lines that show them (`Mat.wrapped`), or, for a `.glb` with UVs in which every spot has its own place, a copy of the file with the picture in it. The sheet (`--out`, default `out/wrap/<name>.png`) shows two photos, the model from there, the side the photos show least, and in pink what is made up. Photos and cameras are not needed afterwards. `--photo`, `--stage`, `--component`, `--at`, `--node`, `--hide`, `--backdrop` and `--scale` as for `compare`. |
| `themes [id]` | The built-in themes with their picture sheets, `--tag` filtering by mood, energy or use (`calm`, `finance`, …). With an id or a path: the guide and every name with its use (`--all`: the theme file whole; `--plate <plate>`: one of its finished scenes). `themes sheet <id\|path>` draws the picture sheet of any theme (`--out <file>`). `themes import <file>` writes a `.theme.json` (`<id>.theme.json` here, or `--out`; `--name` renames it, `--force` replaces a file) from W3C DTCG tokens, Figma variables (the REST API's local variables, or a plugin export of the same) or a design-system `tokens.json`, the format detected unless `--from dtcg\|figma\|design-system` says it. `themes export <id\|path> --to dtcg\|figma\|design-system\|sheet\|frame` writes the theme in that format (`--out <file\|dir>`, `--out -` to print it): `sheet` is a printable one-page HTML theme sheet, `frame` a HyperFrames-style `frame.md`. |
| `fonts` | The font faces a render can use. `fonts add "<Family>"…` downloads a Google Fonts family, every weight and italic, into `public/fonts/`. |
| `editors` | Editors registered on this machine, whether they run and can take a document, and the workspace each has open. Check this (or `doctor`) before building something meant for the app. |
| `open [file]` | Hands the document to an editor, starting an installed one when none runs. The first time it imports a new project and records it in `.motionscript/editor.json` beside the document, one link per editor and workspace; after that it updates that project in place. `--into <projectId>` names the project to update (a document id works too), `--new` imports a copy. `--workspace <folder|id|name>` imports only into an editor that has that workspace open: a workspace folder is matched by the id in its `workspace.json`, anything else by id or name; another open workspace answers `WRONG_WORKSPACE` (with the `workspace` that is open) and imports nothing. It never imports a copy on its own: when the linked project is gone it answers `LINK_GONE` (with its `projectId`), and when the editor already has a project named like an unlinked document it answers `NOT_LINKED` (with the `candidates`); both import nothing, and `--into` or `--new` goes on. A project with `components/` opens only in an editor that imports them; another refuses it (`NOT_SUPPORTED`) and imports nothing. |
| `pull [file]` | Writes the project open in the editor back to the document, with the media it uses in `public/`: edits made in the editor come home. Refuses unless the open project is the linked one (or `--project <id>`); the replaced file is kept in `.motionscript/<name>.before-pull.json`. The component folders the editor writes under `components/` are listed, one line each (`--json`: `components: [{ slug, key }]`). |
| `mcp --surface <name>` | An MCP server on stdio that forwards to the running editor's MCP surface, and lists no tools while none runs. |

`still`, `render`, `review`, `compare`, `wrap` and `open` run `check` first and refuse a document with errors
(`--force` renders anyway). `[file]` defaults to `./video.json`.

## Themes

A theme is one JSON file, `<id>.theme.json`, in the format `@motionscript/sdk/theme`
defines (its JSON Schema is `@motionscript/sdk/theme/schema.json`): colours and
text styles, each with a note on its use, the fonts they are set in (with a
fallback for each when it cannot be fetched), roles, motion (entrance,
stagger, eases, overshoot), what breaks the look (`avoid`), rules and a guide.
It also holds finishes (how a colour is laid on a shape or a solid) and styles
(the props a node takes by `variant`: `shape`, `panel`, `line`, `highlight`,
`stage`, `solid`).
The built-in themes ship with `@motionscript/sdk`: Printed Atlas, Drafting
Table, Chalkboard, Engraving, Woodblock, Field Notebook, Darkroom, Home Screen,
Signal, Airbrush, Mercado, Soft Goods, Desktop 95, Pocket Screen and Realism. All of them name
the same colours (`background`, `surface`, `ink`, `muted`, `primary`,
`secondary`, `accent`, `rule`, plus `series-1` to `series-3`), text styles
(`title`, `heading`, `body`, `label`, `figure`; `default` is `body`) and node
styles, so a document that writes `"fill": "primary"` and `"variant": "shape"`
takes any of them.

`init --theme` writes the compiled theme into `video.json`'s `theme`, which is
all a render reads; `themeSource` beside it (`{ id, revision }`), the theme it
came from; `THEME.md`, the theme as a reader needs it (guide, plates, every
style, finish, colour and text style with its use, fonts, motion, `avoid`,
rules); and `themes/<id>/`, its picture sheet and its plates, finished scenes
to look at and copy from. A plate names its theme without carrying it, and any
command compiles it in: `still themes/engraving/data.json` renders with the
project's fonts. A theme given by path is copied into the project's `themes/`,
and one that `extends` another finds it beside it or among the built-ins. Its
file assets are copied into `public/themes/<id>/` and listed in `THEME.md` with
their kind, role and usage. A finish may name its WGSL by `file`, a path beside
the theme.

`themes sheet <id|path>` draws a theme's picture sheet: a frame that shows
everything it names, then each of its plates. For a theme of your own it is
written into `themes/<id>/` with a picture of each plate.

A theme has one set of colours, with no light or dark modes: a video mixes
light and dark grounds scene by scene, naming the colours it wants. A colour
may alias another (`"{coral-500}"`). Its `rules` are warnings
`check` gives, each with a fix, never a reason to refuse a render:
`maxPerFrame` (no more than `max` visible nodes painting a colour in a sampled
frame), `onlyFonts` (a `fontFamily` outside the theme's fonts), `noRawColors`
(a literal paint, with the theme colour it matches within `tolerance` as the
fix, replacing the hex warning above), `contrast` (WCAG ratio of a text in the
listed styles against the fills under it), `safeArea` (text or a
node painted the `accent` role crossing the inset, replacing the 5% title-safe
warning), `textLength` (words per text in a style) and `namedStyles` (a shape,
stage, solid or chart with no style of the theme's, or with corners, line
weights, shadows, a finish or materials set by hand over one). The frame rules read the
frames `check` measures for its layout warnings, so `--no-layout` skips them. A
rule kind this version does not know is skipped with a warning. The evaluation
is `checkThemeRules` from `@motionscript/sdk/theme`. `init --theme` records each built-in pick in
`$MOTIONSCRIPT_HOME/themes-recent.json`, which `auto` reads to stay off the
themes used last.

## Projects

- **A document project** (what `init` makes) is a folder with a document and a
  `public/` folder. It renders on this package's own engine, which has
  code blocks and formulas (`code`, `latex`) built in. Everything else is a kit's part, copied in with `add`.
  Nothing is installed in the folder.
- **A code project** (`init --code`) is a package depending on
  `@motionscript/server`; its `src/project.ts` exports the node types its
  documents name: packages', kits' and its own. It renders on the project's engine, never
  this package's: a node class from a second copy of core is not an instance of
  the first copy's classes and draws as an empty placeholder. Rendering a code
  project runs its code, so read a project you were sent before rendering it.

The nearest folder at or above the document with a `video.json` or a `package.json` settles which it is, and nothing above a
repository's root counts. So a video's folder inside another project is a project of its own. A `package.json` makes a code
project only if it names `@motionscript/server` and has a `src/project.ts` beside it.

**Components** are a document project's own node types, with nothing to install:
`components/<slug>/node.tsx` default-exports a `component2d` (or `component3d`)
whose `key` a document names as a `type`, beside any `.ts`, `.tsx` or `.json`
files it imports by relative path, any `.wgsl` files its shaders name, and an optional `node.json` inspector config.
It is the folder an editor's library keeps, so one copies across unchanged.
Every command compiles them with esbuild (cached in
`.motionscript/cache/components/`) and registers them on this package's engine.
A component keeps its own pictures, video, sound and models in `assets/` beside
`node.tsx` and imports them (`import logo from "./assets/logo.png"`): the import is
a string to give a media prop or a fill's `src`, and the file is declared for you.
A component imports the engine from `@motionscript/sdk/v1`, and formulas or code
blocks from `@motionscript/math/v1` or `@motionscript/code/v1`, which link to the
very modules the command loaded. `check`
reports each one that does not compile or link, a key a built-in node already has, and
warns where it breaks the design rules: an import that is not versioned (`/v1`) or relative,
a command named `to`/`set` or after one every shape takes, a switch or colour or
line-weight prop where a fill or stroke belongs, more than eight props, and a
component the document never uses. Components are code: read a project you were
sent before rendering it.

**Shaders** can be in files: where a document or a component takes WGSL as `source`,
`"file": "look/ink.wgsl"` names the file instead, from the project's folder in a
document and from the file that names it in a component. The text is put in as the
project loads, so the engine and an editor never see a file. Nothing outside the
project's folder (the component's own and its `shared/`, in a component) is read: not
by `..`, an absolute path, a drive or a link. `check` names the file, line and column of
WGSL that does not compile, and says which file is missing or given beside a `source`.
`pull` names the files again for the shaders an editor left as they were.

**Assets** go in `public/` and a document names them relative to it
(`"src": "clips/intro.mp4"`). Every file there is declared to the engine for you:
images by their header, video and audio through ffprobe, fonts (TrueType,
OpenType, WOFF or WOFF2) by the family, weight and slant the file declares (falling back to its name:
`public/fonts/Lora-Bold.ttf` is `Lora` at 700, `Lora-BoldItalic.ttf` its italic).
An italic is a style, not a family: text names `fontFamily: "Lora"` and
`fontStyle: "italic"`, and is set in a true italic when an italic face is
declared. An undeclared image draws nothing and an undeclared font falls back
without an error, which is why `check` names both.

**Maps** read their outlines from the hosted files, kept in
`~/.motionscript/cache/data/` once fetched, or from the project's own in
`public/data/geography/regions/` (`countries/FR.json`, ours or GeoJSON). `check`
names a region that is in neither.

**Molecules**: the biology kit's `macroMolecule` and `smallMolecule` name one by
its Protein Data Bank code or a common name (`2DN2`, `hemoglobin`, `caffeine`),
from the hosted files, kept in `~/.motionscript/cache/data/` once fetched. For any
other, put its file in `public/data/biology/structures/` (`.cif`, `.pdb`) or
`public/data/biology/compounds/` (`.sdf`) and name it by the file's name; it wins
over a hosted one of that name. `check` names each one it cannot find, and who the
data is from.

**Text** with no `fontFamily` is set in Inter; Inter (400, 500, 700) and
JetBrains Mono (400, 700) ship with this package under the SIL Open Font
License (`fonts/*/OFL.txt`).

## Library kits

`motionscript add` makes a copy, and from then on the code is the project's own: change it freely.

| | In a folder with a `video.json` | In a code project |
| --- | --- | --- |
| A component | `components/<kit>/<part>/`, a node type like any other | `motionscript/<kit>/<part>/` (in `src/` when there is one) |
| Code a kit's parts share | `components/<kit>/shared/`, one copy | `motionscript/<kit>/shared/`, one copy |
| A material, look, brush, curve… | `components/<kit>/<part>.json`, to put into the document | `motionscript/<kit>/<part>.ts` |
| A picture, sound or model | `public/kits/<kit>/` | the same |
| To use it | name the node type | `import { nodes, TrussBridge } from './motionscript'` |

`kits.json` beside the copies says what each is from, which version, and how each file was when it was
written, which is how `update` knows an edited file. Commit it. The parts of one kit are always on one
version of the code they share. The design rules `check` holds your own components to are not applied to
a copy; its `node.json` keeps where it is from, `"kit": "<kit>/<part>@<version>"`, which the app reads on
`open` and writes on `pull`.

**Kits that are not ours** are not checked by Motionscript, and their components run code. `add` lists the
files, the packages they import and anything that reaches for the network, and asks. The answer holds for
that exact commit (or, for a website, those exact files). With nobody at the terminal it stops with
`NOT_CHECKED`; `--yes` is for when a person has agreed.

**Making one** takes a folder and no account:

```
kit.json            { "id": "realism", "name": "Realism", "line": "Worn, real things.", "items": ["brick"] }
brick/part.json     { "name": "Brick", "line": "One brick." }
brick/node.tsx      or shader.json with shader.wgsl, look.json, brush.json, path.json, easing.json
brick/still.json    how its picture is set, if not as it comes: { "props": {}, "view": {} }, with "parent" and
                    "beside" for a part that needs others: a curve in its axes; a surface, a sky or a 3D look may
                    give "nodes" to be seen on, those with "wears" in the surface
shared/             code its parts import as ../shared/<file>
```

`motionscript kit check` says what to fix and draws every part. Then push it to a public repository.

### How ours are trusted

A component runs with this process's full access, so nothing is used unchecked: the index has to be
signed with a key in `src/kit-keys.ts`, and every item and file has to have the hash the index gives,
also when it comes from the cache. The cache is `$MOTIONSCRIPT_HOME/kits/<host>/`: a part fetched
once works offline, and the index is asked for again after ten minutes. `MOTIONSCRIPT_KITS_URL` names
another place to read kits from, such as a local Studio stack's
`http://127.0.0.1:54321/storage/v1/object/public/kits`; the development key counts for this machine's
own addresses only. The format, the keys and the search are the Studio's `packages/kits`, repeated in
`src/library-kits.ts` as the two are released apart: change both.

## Editors

An editor application that can take a document publishes an *editor connection*:
one file per install, `~/.motionscript/editors/<id>.json` (mode 0600;
`MOTIONSCRIPT_HOME` moves `~/.motionscript`).

```json
{
  "protocol": 1,
  "id": "com.example.editor",
  "name": "Example Editor",
  "version": "1.0.0",
  "launch": { "command": "/usr/bin/open", "args": ["-a", "/Applications/Example Editor.app", "--args"] },
  "running": {
    "pid": 4242,
    "token": "<minted for this run>",
    "status": "http://127.0.0.1:4517/status",
    "open": "http://127.0.0.1:4517/open",
    "export": "http://127.0.0.1:4517/export",
    "mcp": { "scene": "http://127.0.0.1:4517/mcp/scene" }
  }
}
```

- `launch` is how to start it; `running` is present while it runs and removed
  when it quits (a `running` whose `pid` is gone is stale).
- Every request carries `Authorization: Bearer <token>`.
- `GET status` answers `{ "ready": boolean, "workspace": { "id", "name"? } | null, "project": string | null, "features"?: string[] }`
  (a bare workspace id string is read as `{ "id" }`);
  `ready` is false until the editor can take a document (signed in, a workspace open).
  `features` lists `"components"` when it imports a project's `components/`: without it,
  `open` refuses a document with components (`NOT_SUPPORTED`) and posts nothing. It lists `"document"` when it takes the document from the request
  (below): without it, `open` refuses one that names shader files.
  `workspace` keys the document's link, so one editor's projects in two workspaces,
  and two editors (a dev and a release build) in one, keep a link each.
- `POST open` with `{ "path": "<absolute path to the document>", "into"?: "<projectId>", "new"?: true, "document"?: … }`
  imports it (`document`, when there is one, is what to import in place of the file's own JSON: the same with its shader files' text in), with the assets in the `public/` beside it, as a new project, or
  replaces the scenes of the project `into` names, and answers
  `{ "projectId", "name", "updated"? }`, or an error status with
  `{ "error", "fix"?, "code"? }`; `into` is a project id or one of its
  documents' ids; `code` is `PROJECT_NOT_FOUND` when it names neither. An editor that ignores `into` answers without `updated`. Without
  `into` or `new`, an editor may refuse to import a copy beside projects of the
  same name: it answers 409 with `code` `NOT_LINKED` and
  `"candidates": [{ "id", "name", "kind"?, "updatedAt"? }]`. The CLI sends `new`
  only for `open --new`; an editor that does not know it imports as before.
- `POST export` (optional) with `{ "path", "projectId"? }` writes the project it
  has open to `path` as a document, and the files it uses under the `public/`
  beside it, and answers `{ "projectId", "name", "files", "missingFonts", "components"? }`,
  `components` being `[{ "slug", "key" }]`, the folders it wrote under the `components/` beside it;
  `code` is `NOTHING_OPEN` or `PROJECT_NOT_OPEN` when it cannot.
- `mcp` maps surface names to Streamable HTTP MCP endpoints; `motionscript mcp
  --surface <name>` serves the running editor's on stdio, so an agent registers
  one command and never handles the token or the port.

`open` never imports a copy the agent did not ask for. With `--json`, the two
cases that would have made one answer (exit 1, nothing imported):

```json
{ "error": { "code": "LINK_GONE", "message": "The project this document is linked to (p1) is not in Example Editor's open workspace; nothing was imported.", "fix": "Run `motionscript open --into <projectId>` to update another project (the editor's project_list tool lists them), or `motionscript open --new` to import a new copy.", "projectId": "p1" } }
{ "error": { "code": "NOT_LINKED", "message": "Example Editor already has a project named like this document, which is linked to none; nothing was imported.\n  - p7 \"Demo\" (video, updated 2026-12-12T10:00:00Z)", "fix": "Run `motionscript open --into <projectId>` with one of the candidates' ids to update it, or `motionscript open --new` to import a separate copy.", "candidates": [{ "id": "p7", "name": "Demo", "kind": "video", "updatedAt": "2026-12-12T10:00:00Z" }] } }
```

`.motionscript/editor.json` keeps, for each document file name, the link
written last under `documents` (as earlier CLIs wrote it, and still read) and
every link under `links`, each `{ "editor", "workspace"?, "projectId", "name"?, "updatedAt" }`.
A link without a workspace serves any workspace of its editor until one is written.

## Checks

`pnpm --filter @motionscript/cli test`: the pure logic, the editor connection
and the MCP proxy against a stand-in editor, and the commands end to end. The
cases that render skip where there is no GPU adapter (they run on Metal, and on
lavapipe in CI's server lane).

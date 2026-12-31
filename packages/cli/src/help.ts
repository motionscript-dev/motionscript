/** What each command does, as `motionscript --help` lists it, and lines to copy. */
interface CommandHelp {
    /** After the name. */
    takes: string;
    does: string;
    examples: readonly string[];
}

export const COMMAND_HELP: Readonly<Record<string, CommandHelp>> = {
    import: {
        takes: '<url|page.html|Component.tsx> [file]',
        does: `Web UI as a scene of editable layers with its own CSS motion: a browser on this machine lays
the page out, and boxes, type, icons, shadows and transitions become nodes and commands. A .tsx
file is bundled with the project's own React, components and Tailwind. --steps plays the UI
('[{"action":"click","target":"text=Sign in"},{"action":"type","target":"#email","text":"a@b.co"}]'
or a .json file; click, hover, type, press, scroll, wait; target: a CSS selector or text=Label),
with a cursor (--no-cursor). --selector keeps one element, --dark, --css globals.css, --export
<name>, --name the scene (importing the same name replaces it), --at <s>, --scale video px per
CSS px. A new video.json is made when there is none (--size, --fps 60).`,
        examples: ['motionscript import http://localhost:3000/pricing', `motionscript import src/components/login-form.tsx --steps steps.json --name login`],
    },
    init: {
        takes: '[dir]',
        does: `Start a project: video.json, public/ (--size 1920x1080|short|square, --fps 30,
--duration 5, --name, --code for a package with node types of its own, --force).
\`init --component "<Name>"\` starts components/<slug>/node.tsx: a node type of the project's own,
compiled by this command, with nothing to install; with --3d a 3D one, and <slug>.json, a stage
with lights to see it in. \`init --theme <id|auto|path>\` (\`--tag\`)
starts it in a theme: its colours, text styles, finishes and styles compiled into
video.json, THEME.md (the guide, every name and what it is for, motion, rules) to read
first, its picture sheet and finished scenes in themes/<id>/ to look at and copy from, its
file assets copied into public/themes/<id>/, its fonts from
~/.motionscript/fonts (fetched once; fallbacks stand in offline or with --no-install)`,
        examples: ['motionscript init my-video --size short --theme auto', 'motionscript init --component "Coffee mug" --3d'],
    },
    doctor: {
        takes: '',
        does: `What this machine can render (GPU, ffmpeg) and which editors are installed (--json: a summary
with each problem's fix; --verbose: every probe in full)`,
        examples: ['motionscript doctor', 'motionscript doctor --json'],
    },
    nodes: {
        takes: '[type]',
        does: `The node types a document may name (components/ included); with a type, its props and commands.
--json lists what a type adds to its base (node2d, node3d, audio), which \`nodes base\` shows;
--all gives every prop and command of it`,
        examples: ['motionscript nodes canvas3d', 'motionscript nodes text --json'],
    },
    kits: {
        takes: '[words|part]',
        does: `The Library kits: finished components Motionscript hosts for anyone to use, such as a truss
bridge, a house or a Newton's cradle. Search them before you model an object, one argument for
each thing looked for; every answer has its look, its moves and a picture to look at. With a
part's id, its props and commands. \`motionscript add\` copies one. What was fetched once works
offline (~/.motionscript/kits)`,
        examples: ['motionscript kits "truss bridge" "river" --json', 'motionscript kits architecture/trussBridge --json'],
    },
    add: {
        takes: '<part|kit|address>…',
        does: `Copies kit parts into this project, whose code they are from then on. One of ours by id
(\`architecture/trussBridge\`), a whole kit (\`architecture\`), or anyone's: github:owner/repo, with
/part and #tag if wanted, or the https address of a kit.json. In a folder with a video.json a
component goes to components/<kit>/<part>/ and is a node type like any other; in a code project to
motionscript/<kit>/<part>/, and motionscript/index.ts exports it and \`nodes\`. Files go to
public/kits/. A kit that is not ours is not checked by Motionscript: it says what it would write and
asks first (--yes answers for a person who has agreed), and is held to that exact commit`,
        examples: ['motionscript add architecture/trussBridge', 'motionscript add github:owner/repo/brick#v2'],
    },
    update: {
        takes: '[kit|address]…',
        does: `The newest version of what \`add\` copied: shows each file's change, then asks. --yes replaces
the files nobody edited here; an edited one is kept unless --force says otherwise`,
        examples: ['motionscript update', 'motionscript update architecture --yes'],
    },
    kit: {
        takes: 'check [dir]',
        does: `Checks a kit you made, to give away: a folder with kit.json ({ "id", "name", "line", "items" }), a
folder for each item (node.tsx, or shader.json, look.json, path.json…, with part.json saying its
"name" and "line") and shared/ for code they share. Says every rule it breaks and draws each part to
out/kit/ (still.json sets the scene). --pack lists every file in kit.json, which a kit on a website
needs; one on GitHub does not`,
        examples: ['motionscript kit check', 'motionscript kit check my-kit --pack'],
    },
    check: {
        takes: '[file]',
        does: `Problems a render would hit: unknown types, missing assets, undeclared fonts; and where nodes
land once each command settles: off the frame, outside the safe area, text on text or
spilling out of its box; a track where nothing moves for over 2.5 s (--no-layout skips that);
problems in the theme the document was compiled from (themeSource), its assets missing
from public/, and its rules (one accent per frame, only its fonts, no literal colours, a style on
every shape and solid with its corners, lines, finish and materials left to it, contrast, the safe
area, words per text style), each with a fix.
--motion renders it small to find holds a drift hides (a few seconds more)`,
        examples: ['motionscript check', 'motionscript check intro.json --motion'],
    },
    still: {
        takes: '[file]',
        does: `PNGs of frames (--at first,mid,last,2.5s,90 --scale 0.5 --out dir); --theme a,b,c renders the
frame under each theme into out/theme-frames/ in its own fonts, to pick a look`,
        examples: ['motionscript still --at first,mid,last', 'motionscript still scene.json --at 2.5s --scale 1'],
    },
    filmstrip: {
        takes: '[file]',
        does: `Contact sheets of the timeline: every --every 0.5 seconds, each track's first and last frame
and each command's settled frame, labelled (--from 2s --to 6s --scale 0.2 --cols 4 --out dir;
--json maps each cell to its frame, time, track and reason)`,
        examples: ['motionscript filmstrip', 'motionscript filmstrip --from 2s --to 6s --every 0.25'],
    },
    render: {
        takes: '[file]',
        does: `The video (--out out/name.mp4 --codec avc|hevc|av1|vp9 --quality high|standard --scale);
--bitrate 70M sets the bits a second itself, in place of --quality: 12M for a smaller
file, or more than the usual 50M at 1080p30 where everything moves, as in a field of grass;
--samples 16 averages that many draws into each frame, more than its scenes ask for
themselves: exact motion blur and depth of field, at 16 times the drawing (also on still);
--transparent keeps what is see-through, in a .webm with an alpha channel (also on still: a PNG with one);
--out out/name.png writes a picture of every frame, name-0000.png on, with no sound`,
        examples: ['motionscript render --out out/final.mp4', 'motionscript render lower-third.json --transparent', 'motionscript render intro.json --scale 0.5 --samples 16', 'motionscript render meadow.json --bitrate 70M'],
    },
    review: {
        takes: '[file]',
        does: `A 3D stage's model from all six sides and at an angle, in plain clay, and its wireframe, on one sheet, with its size
(--stage <id> when there are several, --at last, --node a,b to see only those nodes, --hide a,b,
--real for its own materials, --backdrop to keep its ground and backdrop, --target 0,1,0
--span 2 for a close-up, --scale 1, --out file.png, --glb model.glb for the meshes too). --component <key> reviews one 3D component,
with no document needed`,
        examples: ['motionscript review --component coffeeMug', 'motionscript review scene.json --node roof --target 0,5,0 --span 2'],
    },
    camera: {
        takes: '<points>',
        does: `The cameras 1 to 6 photos were taken from and the places of the points marked in them, together.
One photo: { "size": [1600, 1200], "points": [{ "name", "pixel": [x, y], "at": [x, y, z] }],
"relations": [{ "mirrored": ["left ear", "right ear"] }, { "ground": ["left paw"] }] }, "at" being
a guess ("within": 0 if exact). Several: "photos": [{ "name", "file" }] and "pixels": { photo:
[x, y] } per point, "at" not needed, one { "distance", "between" } for the size. "places": [{ "name",
"photo", "pixel", "on": "ground" or { "z": "a point" } }] or { "name", "at" } reads more off the
photos, and "measure": [[a, b]] sizes between any two. Says how far off
each answer may be, what does not fit, and what to add (--size or --reference <photo> for the
only photo's size, --fov, --level for a camera held level, --out).
camera <photo> [--region x,y,w,h] instead writes that part enlarged under a grid of the photo's
pixels, to mark points by, or several on one sheet (--region "door:x,y,w,h sill:x,y,w,h"); camera <points> --photo front [--region …] with its marks and outline drawn in.
A photo's "rough": [[[x, y], …]], 20 to 60 points round the subject and its holes, is moved
to the edges near it and written as its "outline"`,
        examples: ['motionscript camera points.json --reference front.jpg', 'motionscript camera front.jpg --region 400,200,300,300'],
    },
    compare: {
        takes: '[file]',
        does: `--reference <photo> beside the 3D stage's render and the model's outline over the photo
(--camera <what camera wrote>, else the stage's own; --mask <the subject white on black, or its outline
as JSON> scores the overlap and says which part or step to change, how far and which way;
a camera from marked points stays where they put it, one written by hand moves a little to fit,
--no-fit leaves it too). A photo's "hidden": [[x, y, w, h] or a closed line] is where something
stands in front, and is not judged. Without --reference, every photo that
the --camera file names, or --photo a,b. --region all or x,y,w,h for a closer look; --stage,
--component, --at, --node, --hide, --backdrop, --cols, --scale as for review; --out dir`,
        examples: ['motionscript compare scene.json --reference front.jpg --camera points.camera.json --mask front-mask.png', 'motionscript compare --component elephant --camera points.camera.json --photo front'],
    },
    form: {
        takes: '',
        does: `A thing's form out of 2 to 6 photos of it: --camera <what camera wrote>, whose photos name their
"file", "outline" and "hidden" (what stands in front). Stand 15 to 30 degrees apart: what two
photos show is measured, what one shows is shaped by light and outline, what none shows is
guessed, and the answer says how much of each there is and where another photo helps. Further
than 48 degrees apart nothing can be compared, and you get the body only. All from about one
side, how deep it is stays open: without --start it is held to about its width, and it says so.
It suits uneven surfaces with a grain: skin, bark, stone. Flat faces, clean curves and gloss it
dents: model those by hand.
--start <component, or file.glb> begins with a form of yours in the cameras' units, of closed
parts: photos move it where they tell, and it stays as you made it where they don't, so model
the back, thin parts and what lies in shadow. --body stops at the body, in seconds.
--detail x0,y0,z0,x1,y1,z1 is a box around one part, such as a head, by two opposite corners in
the cameras' units: it gets finer relief and more triangles, in the same closed form.
Writes public/forms/<--name>.glb (--triangles 150000), the cameras as corrected for \`wrap\` and
\`compare\`, and a sheet with photo, form and where it comes from. Takes 1 to 5 minutes; --photo a,b,
--out sheet.png, --scale`,
        examples: ['motionscript form --camera points.camera.json --body', 'motionscript form --camera points.camera.json --start bust --detail -0.12,1.4,-0.2,0.12,1.7,0.1'],
    },
    wrap: {
        takes: '[file]',
        does: `The photos laid on the finished model: --camera <what camera wrote>, whose photos name their
"file", "mask" or "outline" and "hidden" (what stands in front; it lands on the model otherwise).
Each spot takes the photo that sees it straightest and sharpest, evened out in brightness, the
light they were taken in taken out as far as the form explains it (--light 0 leaves it in, 1
insists); what no photo shows is made up from what is around it. Writes a picture into
public/wraps/<--name> and prints the lines that show it, and a sheet with photo, model, the side
photos show least and in pink what is made up. A model file with UVs of its own gets the picture
in a copy of the file, its normal picture kept. A part keeps its own roughness, maps, relief and
emission. Glass, polished metal and what else is smooth enough to mirror are left out, as photos
of them show the room; --only and --skip name parts or nodes. --size <longest side, 4096>,
--relief <height of light over dark, for bark and stone>, --photo a,b; --stage, --component,
--node, --hide, --scale as for review; --at <moment> whose light the brightness is measured in, by
itself the shot whose light is nearest the photos'; --out sheet.png`,
        examples: ['motionscript wrap --component stump --camera points.camera.json', 'motionscript wrap scene.json --camera points.camera.json --skip window,door'],
    },
    themes: {
        takes: '[id]',
        does: `The built-in themes (--tag calm|finance|…), each with its picture sheet. With an id or a
path: the guide and everything the theme names (--all: the theme file whole); --plate <plate> gives
one of its finished scenes, to copy from.
\`themes sheet <id|path>\` draws the picture sheet of any theme (--out file).
\`themes import <file>\` writes a .theme.json from DTCG tokens, Figma variables or a design-system
tokens.json (--from dtcg|figma|design-system, detected when left out; --name, --out, --force).
\`themes export <id|path> --to dtcg|figma|design-system|sheet|frame\` writes the theme in that
format: sheet is a printable HTML page, frame a HyperFrames-style frame.md
(--out <file|dir|->, --force)`,
        examples: ['motionscript themes --tag calm', 'motionscript themes export annual-report --to sheet --out sheet.html'],
    },
    fonts: {
        takes: '',
        does: `The font faces a render can use; \`fonts add "<Family>"\` downloads a Google Fonts family,
every weight and italic, into public/fonts/`,
        examples: ['motionscript fonts', 'motionscript fonts add "Lora" "DM Sans"'],
    },
    editors: {
        takes: '',
        does: `Registered editors and whether they are running`,
        examples: ['motionscript editors'],
    },
    open: {
        takes: '[file]',
        does: `Hand the document to an editor (starts an installed one if needed). Updates the project it
became last time in that editor and workspace (.motionscript/editor.json); --into <projectId>
(or its documentId) names one, --new imports a copy. --workspace <folder|id|name> imports only
into an editor with that workspace open (WRONG_WORKSPACE otherwise). Never imports a copy on its own: a linked project that is gone
(LINK_GONE) or a same-named one the editor already has (NOT_LINKED, with its candidates) is an
error; answer it with --into or --new.
A project with components/ needs an editor that imports them`,
        examples: ['motionscript open', 'motionscript open intro.json --new'],
    },
    pull: {
        takes: '[file]',
        does: `Write the project open in the editor back to the document, its media into public/ and its
components into components/
(--project <projectId>; the replaced file is kept in .motionscript/)`,
        examples: ['motionscript pull'],
    },
    mcp: {
        takes: '--surface <s>',
        does: `An MCP server (stdio) forwarding to the running editor's tools`,
        examples: ['motionscript mcp --surface scene'],
    },
};

const COLUMN = 22;

/** Every command, for `motionscript --help`. */
export const HELP = `motionscript: make videos from JSON documents, with no editor and no browser.

Usage: motionscript <command> [options]   (add --json to any command for machine-readable output, on one line)

${Object.entries(COMMAND_HELP).map(([name, { takes, does }]) => {
    const left = `  ${name}${takes && ` ${takes}`}`;
    return left.padEnd(COLUMN) + does.replace(/\n/g, `\n${' '.repeat(COLUMN)}`);
}).join('\n')}

Every command takes --cwd <dir>. Render commands take --software (no GPU) and --ffmpeg <path>.
Exit code 3: the files are written, but an object is missing from the picture (it says which and why).
[file] defaults to ./video.json. Assets go in public/ and are named relative to it.

\`motionscript <command> --help\` shows one command, with examples.`;

/** One command's part, or `null` for a command there is none of. */
export function helpOf(command: string): string | null {
    if (!Object.hasOwn(COMMAND_HELP, command)) return null;
    const { takes, does, examples } = COMMAND_HELP[command];
    return `Usage: motionscript ${command}${takes && ` ${takes}`} [options]\n\n${does}\n\n${examples.length > 1 ? 'Examples' : 'Example'}:\n${examples.map((e) => `  ${e}`).join('\n')}\n\n--json gives one line of JSON, --cwd <dir> says where. \`motionscript --help\` lists every command.`;
}

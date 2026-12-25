import { parseInvocation } from './args.js';
import { camera } from './commands/camera.js';
import { check } from './commands/check.js';
import { compare } from './commands/compare.js';
import { doctor } from './commands/doctor.js';
import { editors } from './commands/editors.js';
import { filmstrip } from './commands/filmstrip.js';
import { fonts } from './commands/fonts.js';
import { init } from './commands/init.js';
import { mcp } from './commands/mcp.js';
import { nodes } from './commands/nodes.js';
import { open } from './commands/open.js';
import { pull } from './commands/pull.js';
import { render } from './commands/render.js';
import { review } from './commands/review.js';
import { still } from './commands/still.js';
import { themes } from './commands/themes.js';
import type { Context } from './context.js';
import { errorJson, errorText, processIo, type Io, type Outcome } from './output.js';
import { cliVersion } from './paths.js';

const COMMANDS: Record<string, (ctx: Context) => Promise<Outcome>> = { init, doctor, nodes, check, still, filmstrip, render, review, camera, compare, themes, fonts, editors, open, pull };

export const HELP = `motionscript: make videos from JSON documents, with no editor and no browser.

Usage: motionscript <command> [options]   (add --json to any command for machine-readable output, on one line)

  init [dir]          Start a project: video.json, public/ (--size 1920x1080|short|square, --fps 30,
                      --duration 5, --name, --code for a package with node types of its own, --force).
                      \`init --component "<Name>"\` starts components/<slug>/node.tsx: a node type of the project's own,
                      compiled by this command, with nothing to install. \`init --theme <id|auto|path>\` (\`--tag\`)
                      starts it in a theme: its colours and text styles compiled into
                      video.json, THEME.md (the guide, usage notes, fonts, motion, assets, what to avoid, rules) to
                      read first, its file assets copied into public/themes/<id>/, its fonts from
                      ~/.motionscript/fonts (fetched once; fallbacks stand in offline or with --no-install)
  doctor              What this machine can render (GPU, ffmpeg) and which editors are installed (--json: a summary
                      with each problem's fix; --verbose: every probe in full)
  nodes [type]        The node types a document may name (components/ included); with a type, its props and commands.
                      --json lists what a type adds to its base (node2d, node3d, audio), which \`nodes base\` shows;
                      --all gives every prop and command of it
  check [file]        Problems a render would hit: unknown types, missing assets, undeclared fonts; and where nodes
                      land once each command settles: off the frame, outside the safe area, text on text or
                      spilling out of its box; a track where nothing moves for over 2.5 s (--no-layout skips that);
                      problems in the theme the document was compiled from (themeSource), its assets missing
                      from public/, and its rules (one accent per frame, only its fonts, no literal colours,
                      contrast, the safe area, words per text style), each with a fix.
                      --motion renders it small to find holds a drift hides (a few seconds more)
  still [file]        PNGs of frames (--at first,mid,last,2.5s,90 --scale 0.5 --out dir); --theme a,b,c renders the
                      frame under each theme into out/theme-frames/ in its own fonts, to pick a look
  filmstrip [file]    Contact sheets of the timeline: every --every 0.5 seconds, each track's first and last frame
                      and each command's settled frame, labelled (--from 2s --to 6s --scale 0.2 --cols 4 --out dir;
                      --json maps each cell to its frame, time, track and reason)
  render [file]       The video (--out out/name.mp4 --codec avc|hevc|av1|vp9 --quality high|standard --scale);
                      --shutter 180 blurs motion across that many degrees of each frame, --samples 16 the
                      subframes averaged for it (16 by default with --shutter; also on still)
  review [file]       A 3D stage's model from six sides in plain clay, and its wireframe, on one sheet, with its size
                      (--stage <id> when there are several, --at last, --node a,b to see only those nodes, --hide a,b,
                      --real for its own materials, --backdrop to keep its ground and backdrop, --target 0,1,0
                      --span 2 for a close-up, --scale 1, --out file.png, --glb model.glb for the meshes too). --component <key> reviews one 3D component,
                      with no document needed
  camera <points>     The cameras 1 to 6 photos were taken from and the places of the points marked in them, together.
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
                      to the edges near it and written as its "outline"
  compare [file]      --reference <photo> beside the 3D stage's render and the model's outline over the photo
                      (--camera <what camera wrote>, else the stage's own; --mask <the subject white on black, or its outline
                      as JSON> scores the overlap and says which part or step to change, how far and which way;
                      a camera from marked points stays where they put it, one written by hand moves a little to fit,
                      --no-fit leaves it too). A photo's "hidden": [[x, y, w, h] or a closed line] is where something
                      stands in front, and is not judged. Without --reference, every photo that
                      the --camera file names, or --photo a,b. --region all or x,y,w,h for a closer look; --stage,
                      --component, --at, --node, --hide, --backdrop, --cols, --scale as for review; --out dir
  themes [id]         The built-in themes (--tag calm|punchy|finance|…): colours, text styles and motion; with
                      an id, the theme file whole.
                      \`themes import <file>\` writes a .theme.json from DTCG tokens, Figma variables or a design-system
                      tokens.json (--from dtcg|figma|design-system, detected when left out; --name, --out, --force).
                      \`themes export <id|path> --to dtcg|figma|design-system|sheet|frame\` writes the theme in that
                      format: sheet is a printable HTML theme sheet, frame a HyperFrames-style frame.md
                      (--out <file|dir|->, --force)
  fonts               The font faces a render can use; \`fonts add "<Family>"\` downloads a Google Fonts family,
                      every weight and italic, into public/fonts/
  editors             Registered editors and whether they are running
  open [file]         Hand the document to an editor (starts an installed one if needed). Updates the project it
                      became last time in that editor and workspace (.motionscript/editor.json); --into <projectId>
                      (or its documentId) names one, --new imports a copy. --workspace <folder|id|name> imports only
                      into an editor with that workspace open (WRONG_WORKSPACE otherwise). Never imports a copy on its own: a linked project that is gone
                      (LINK_GONE) or a same-named one the editor already has (NOT_LINKED, with its candidates) is an
                      error; answer it with --into or --new.
                      A project with components/ needs an editor that imports them
  pull [file]         Write the project open in the editor back to the document, its media into public/ and its
                      components into components/
                      (--project <projectId>; the replaced file is kept in .motionscript/)
  mcp --surface <s>   An MCP server (stdio) forwarding to the running editor's tools

Every command takes --cwd <dir>. Render commands take --software (no GPU) and --ffmpeg <path>.
[file] defaults to ./video.json. Assets go in public/ and are named relative to it.`;

export async function main(argv: readonly string[], io: Io = processIo, env: NodeJS.ProcessEnv = process.env): Promise<number> {
    let json = argv.includes('--json');
    try {
        const inv = parseInvocation(argv);
        json = Boolean(inv.flags.json);
        if (inv.flags.version) {
            io.out(json ? JSON.stringify({ version: cliVersion() }) : cliVersion());
            return 0;
        }
        if (!inv.command || inv.flags.help || inv.command === 'help') {
            io.out(HELP);
            return 0;
        }
        const ctx: Context = { inv, io, env };
        if (inv.command === 'mcp') {
            await mcp(ctx);
            return 0;
        }
        const run = COMMANDS[inv.command];
        if (!run) {
            const message = `Unknown command "${inv.command}".`;
            if (json) io.out(JSON.stringify(errorJson(new Error(message))));
            else io.err(`${message}\n\n${HELP}`);
            return 2;
        }
        const outcome = await run(ctx);
        // One line: an agent re-reads every byte of it on each later turn.
        io.out(json ? JSON.stringify(outcome.json) : outcome.text);
        return outcome.exitCode ?? 0;
    } catch (error) {
        if (json) io.out(JSON.stringify(errorJson(error)));
        else io.err(errorText(error));
        return (error as { exitCode?: number }).exitCode ?? 1;
    }
}

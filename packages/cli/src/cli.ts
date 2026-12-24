import { parseInvocation } from './args.js';
import { check } from './commands/check.js';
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
import { still } from './commands/still.js';
import { themes } from './commands/themes.js';
import type { Context } from './context.js';
import { errorJson, errorText, processIo, type Io, type Outcome } from './output.js';
import { cliVersion } from './paths.js';

const COMMANDS: Record<string, (ctx: Context) => Promise<Outcome>> = { init, doctor, nodes, check, still, filmstrip, render, themes, fonts, editors, open, pull };

export const HELP = `motionscript: make videos from JSON documents, with no editor and no browser.

Usage: motionscript <command> [options]   (add --json to any command for machine-readable output, on one line)

  init [dir]          Start a project: video.json, public/ (--size 1920x1080|short|square, --fps 30,
                      --duration 5, --name, --code for a package with node types of its own, --force).
                      \`init --component "<Name>"\` starts components/<slug>/node.tsx: a node type of the project's own,
                      compiled by this command, with nothing to install (\`--3d\`: a solid one, for a canvas3d). \`init --theme <id|auto|path>\` (\`--tag\`)
                      starts it in a theme: its colours, text styles, finishes and styles compiled into
                      video.json, THEME.md (the guide, every name and what it is for, motion, rules) to read
                      first, its picture sheet and finished scenes in themes/<id>/ to look at and copy from, its
                      file assets copied into public/themes/<id>/, its fonts from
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
                      from public/, and its rules (one accent per frame, only its fonts, no literal colours, a style on
                      every shape and solid with its corners, lines, finish and materials left to it, contrast, the safe area, words per text style), each with a fix.
                      --motion renders it small to find holds a drift hides (a few seconds more)
  still [file]        PNGs of frames (--at first,mid,last,2.5s,90 --scale 0.5 --out dir); --theme a,b,c renders the
                      frame under each theme into out/theme-frames/ in its own fonts, to pick a look
  filmstrip [file]    Contact sheets of the timeline: every --every 0.5 seconds, each track's first and last frame
                      and each command's settled frame, labelled (--from 2s --to 6s --scale 0.2 --cols 4 --out dir;
                      --json maps each cell to its frame, time, track and reason)
  render [file]       The video (--out out/name.mp4 --codec avc|hevc|av1|vp9 --quality high|standard --scale);
                      --shutter 180 blurs motion across that many degrees of each frame, --samples 16 the
                      subframes averaged for it (16 by default with --shutter; also on still)
  themes [id]         The built-in themes (--tag calm|finance|…), each with its picture sheet. With an id or a
                      path: the guide and everything the theme names (--all: the theme file whole);
                      --plate <plate> gives one of its finished scenes, to copy from.
                      \`themes sheet <id|path>\` draws the picture sheet of any theme (--out file).
                      \`themes import <file>\` writes a .theme.json from DTCG tokens, Figma variables or a design-system
                      tokens.json (--from dtcg|figma|design-system, detected when left out; --name, --out, --force).
                      \`themes export <id|path> --to dtcg|figma|design-system|sheet|frame\` writes the theme in that
                      format: sheet is a printable HTML page, frame a HyperFrames-style frame.md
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

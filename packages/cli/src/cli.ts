import { parseInvocation } from './args.js';
import { check } from './commands/check.js';
import { doctor } from './commands/doctor.js';
import { editors } from './commands/editors.js';
import { init } from './commands/init.js';
import { mcp } from './commands/mcp.js';
import { nodes } from './commands/nodes.js';
import { open } from './commands/open.js';
import { render } from './commands/render.js';
import { still } from './commands/still.js';
import type { Context } from './context.js';
import { errorJson, errorText, processIo, type Io, type Outcome } from './output.js';
import { cliVersion } from './paths.js';

const COMMANDS: Record<string, (ctx: Context) => Promise<Outcome>> = { init, doctor, nodes, check, still, render, editors, open };

export const HELP = `motionscript: make videos from JSON documents, with no editor and no browser.

Usage: motionscript <command> [options]   (add --json to any command for machine-readable output)

  init [dir]          Start a project: video.json, public/ (--size 1920x1080|short|square, --fps 30,
                      --duration 5, --name, --code for a package with node types of its own, --force)
  doctor              What this machine can render (GPU, ffmpeg) and which editors are installed
  nodes [type]        The node types a document may name; with a type, its props and commands
  check [file]        Problems a render would hit: unknown types, missing assets, undeclared fonts
  still [file]        PNGs of frames (--at first,mid,last,2.5s,90 --scale 0.5 --out dir)
  render [file]       The video (--out out/name.mp4 --codec avc|hevc|av1|vp9 --quality high|standard --scale)
  editors             Registered editors and whether they are running
  open [file]         Hand the document to an editor as a new project (starts an installed one if needed)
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
            if (json) io.out(JSON.stringify(errorJson(new Error(message)), null, 2));
            else io.err(`${message}\n\n${HELP}`);
            return 2;
        }
        const outcome = await run(ctx);
        io.out(json ? JSON.stringify(outcome.json, null, 2) : outcome.text);
        return outcome.exitCode ?? 0;
    } catch (error) {
        if (json) io.out(JSON.stringify(errorJson(error), null, 2));
        else io.err(errorText(error));
        return (error as { exitCode?: number }).exitCode ?? 1;
    }
}

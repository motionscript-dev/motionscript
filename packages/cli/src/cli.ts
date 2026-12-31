import { parseInvocation } from './args.js';
import { add } from './commands/add.js';
import { camera } from './commands/camera.js';
import { check } from './commands/check.js';
import { compare } from './commands/compare.js';
import { doctor } from './commands/doctor.js';
import { editors } from './commands/editors.js';
import { filmstrip } from './commands/filmstrip.js';
import { fonts } from './commands/fonts.js';
import { importCommand } from './commands/import.js';
import { init } from './commands/init.js';
import { kit } from './commands/kit.js';
import { kits } from './commands/kits.js';
import { mcp } from './commands/mcp.js';
import { nodes } from './commands/nodes.js';
import { open } from './commands/open.js';
import { pull } from './commands/pull.js';
import { render } from './commands/render.js';
import { review } from './commands/review.js';
import { still } from './commands/still.js';
import { themes } from './commands/themes.js';
import { form } from './commands/form.js';
import { update } from './commands/update.js';
import { wrap } from './commands/wrap.js';
import type { Context } from './context.js';
import { HELP, helpOf } from './help.js';
import { errorJson, errorText, processIo, type Io, type Outcome } from './output.js';
import { cliVersion } from './paths.js';

const COMMANDS: Record<string, (ctx: Context) => Promise<Outcome>> = { init, doctor, nodes, kits, kit, add, update, check, still, filmstrip, render, review, camera, compare, form, wrap, themes, fonts, editors, open, pull, import: importCommand };


export async function main(argv: readonly string[], io: Io = processIo, env: NodeJS.ProcessEnv = process.env): Promise<number> {
    let json = argv.includes('--json');
    try {
        const inv = parseInvocation(argv);
        json = Boolean(inv.flags.json);
        if (inv.flags.version) {
            io.out(json ? JSON.stringify({ version: cliVersion() }) : cliVersion());
            return 0;
        }
        const asked = inv.command === 'help' ? inv.positionals[0] : inv.flags.help ? inv.command : undefined;
        if (!inv.command || inv.flags.help || inv.command === 'help') {
            io.out((asked !== undefined && helpOf(asked)) || HELP);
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

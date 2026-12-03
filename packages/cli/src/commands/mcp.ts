import type { Context } from '../context.js';
import { runMcpProxy } from '../mcp-proxy.js';
import { CliError } from '../output.js';
import { cliVersion, editorsDir } from '../paths.js';

/** Serves MCP on stdio until the client closes it; stdout belongs to the protocol, so nothing else is printed there. */
export async function mcp(ctx: Context): Promise<void> {
    const surface = ctx.inv.flags.surface;
    if (!surface) throw new CliError('mcp needs --surface (the editor\'s MCP surface, e.g. scene or library).', undefined, 'INVALID_OPTION');
    await runMcpProxy({
        surface,
        input: process.stdin,
        output: process.stdout,
        dir: editorsDir(ctx.env),
        version: cliVersion(),
        log: (text) => ctx.io.err(`[motionscript mcp] ${text}`),
    });
}

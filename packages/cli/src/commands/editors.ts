import type { Context } from '../context.js';
import { listEditors } from '../editors.js';
import type { Outcome } from '../output.js';
import { editorsDir } from '../paths.js';

export async function editors(ctx: Context): Promise<Outcome> {
    const list = await listEditors({ dir: editorsDir(ctx.env) });
    const lines = list.length === 0
        ? [`No editors registered in ${editorsDir(ctx.env)}.`]
        : list.map((e) => {
            const state = e.running
                ? e.status?.ready ? 'running, ready' : e.status ? 'running, not ready: sign in or open a workspace there' : `running, no status (${e.statusError})`
                : e.installed ? 'installed, not running' : 'not running';
            return `${e.name}${e.version ? ` ${e.version}` : ''} [${e.id}]: ${state}${e.mcp.length ? `; MCP: ${e.mcp.join(', ')}` : ''}`;
        });
    return { json: { editors: list }, text: lines.join('\n') };
}

import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import { openEngine, resolveProject, type Project } from '../project.js';

function projectOrDefault(cwd: string): Project {
    try {
        return resolveProject(cwd);
    } catch {
        // Listing what a document may name needs no document: this package's own kits answer.
        return { root: cwd, mode: 'document', documentPath: null, publicDir: `${cwd}/public` };
    }
}

export async function nodes(ctx: Context): Promise<Outcome> {
    const { positionals, cwd } = ctx.inv;
    const { engine, components } = await openEngine(projectOrDefault(cwd));
    const origins = new Map([...components.keys].map(([slug, key]) => [key, `components/${slug}`]));
    try {
        const key = positionals[0];
        if (key) {
            const type = await engine.nodeType(key);
            if (!type) throw new CliError(`No node type "${key}".`, '`motionscript nodes` lists them all.', 'UNKNOWN_NODE');
            const lines = [`${type.key}${type.within ? ` (inside ${type.within.join(' or ')})` : ''}${type.beside ? ` (beside ${type.beside.join(' or ')})` : ''}`, '', 'Props (the starting state):'];
            for (const [prop, d] of Object.entries(type.properties)) {
                if (d.deprecated) continue;
                const extra = [d.default !== undefined && `default ${JSON.stringify(d.default)}`, d.options && `one of ${JSON.stringify(d.options)}`].filter(Boolean).join(', ');
                lines.push(`  ${prop}: ${d.kind}${extra ? ` (${extra})` : ''}`);
            }
            lines.push('', 'Commands:');
            for (const [command, { args }] of Object.entries(type.commands)) {
                lines.push(`  ${command}(${args.map((a) => a.key).join(', ')})`);
            }
            const origin = origins.get(type.key);
            if (origin) lines.splice(1, 0, `From ${origin}/`);
            return { json: { ...type, ...(origin && { origin }) }, text: lines.join('\n') };
        }
        const vocabulary = await engine.vocabulary();
        const list = [];
        for (const nodeKey of Object.keys(vocabulary.nodes).sort()) {
            const type = await engine.nodeType(nodeKey);
            const origin = origins.get(nodeKey);
            list.push({ key: nodeKey, ...(origin && { origin }), ...(type?.within && { within: type.within }), commands: vocabulary.nodes[nodeKey].commands });
        }
        for (const issue of components.issues) ctx.io.err(`${issue.severity}: ${issue.path}: ${issue.message}`);
        return {
            json: { nodes: list, commands: vocabulary.commands, ...(components.issues.length > 0 && { componentIssues: components.issues }) },
            text: [
                ...list.map((n) => `${n.key}${n.origin ? ` [${n.origin}]` : ''}${n.within ? ` (in ${n.within.join('/')})` : ''}: ${n.commands.join(', ')}`),
                '',
                `Commands on any node: ${vocabulary.commands.join(', ')}`,
                '`motionscript nodes <type>` shows a type\'s props and command arguments.',
            ].join('\n'),
        };
    } finally {
        await engine.close();
    }
}

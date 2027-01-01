import { valueKinds3D, type ValueKind3D } from '@motionscript/core';
import type { MotionScriptServerEngine, ServerNodeType } from '@motionscript/server';
import type { Context } from '../context.js';
import { CliError, type Outcome } from '../output.js';
import { openEngine, resolveProject, type Project } from '../project.js';

export function projectOrDefault(cwd: string): Project {
    try {
        return resolveProject(cwd);
    } catch {
        // Listing what a document may name needs no document: this package's own kits answer.
        return { root: cwd, mode: 'document', documentPath: null, publicDir: `${cwd}/public` };
    }
}

/** What every node of a dimension shares; `nodes <type> --json` lists only what a type adds to its base. */
export type BaseName = 'node2d' | 'node3d' | 'audio';
type Part = Pick<ServerNodeType, 'properties' | 'commands'>;

export function baseOf(type: Part): BaseName {
    return !('x' in type.properties) ? 'audio' : 'z' in type.properties ? 'node3d' : 'node2d';
}

/** Per base, the props and commands every member has, each as most of them describe it. */
export function baseSets(types: readonly Part[]): Record<BaseName, Part> {
    const shared = <T>(members: ReadonlyArray<Record<string, T>>): Record<string, T> => {
        const out: Record<string, T> = {};
        if (members.length === 0) return out;
        for (const name of Object.keys(members[0])) {
            if (!members.every((m) => name in m)) continue;
            const counts = new Map<string, number>();
            for (const m of members) counts.set(JSON.stringify(m[name]), (counts.get(JSON.stringify(m[name])) ?? 0) + 1);
            out[name] = JSON.parse([...counts].sort((a, b) => b[1] - a[1])[0][0]) as T;
        }
        return out;
    };
    const sets = {} as Record<BaseName, Part>;
    for (const base of ['node2d', 'node3d', 'audio'] as const) {
        const members = types.filter((t) => baseOf(t) === base);
        sets[base] = { properties: shared(members.map((m) => m.properties)), commands: shared(members.map((m) => m.commands)) };
    }
    return sets;
}

/** What `type` adds to its base, or describes differently (another default, other arguments); presets by name only. */
export function ownPart(type: Part, base: Part): Part {
    const differs = <T>(own: Record<string, T>, shared: Record<string, T>) =>
        Object.fromEntries(Object.entries(own).filter(([name, d]) => !(name in shared) || JSON.stringify(d) !== JSON.stringify(shared[name])));
    const properties = differs(type.properties, base.properties);
    for (const [name, d] of Object.entries(properties)) {
        const presets = (d as { presets?: Record<string, unknown> }).presets;
        if (presets && !Array.isArray(presets)) properties[name] = { ...d, presets: Object.keys(presets) } as typeof d;
    }
    return { properties, commands: differs(type.commands, base.commands) };
}

async function describeAll(engine: MotionScriptServerEngine, keys: readonly string[]): Promise<ServerNodeType[]> {
    const out: ServerNodeType[] = [];
    for (const key of keys) {
        const type = await engine.nodeType(key);
        if (type) out.push(type);
    }
    return out;
}

function baseText(sets: Record<BaseName, Part>): string {
    const lines: string[] = [];
    for (const [name, set] of Object.entries(sets)) {
        lines.push(`${name}: what every ${name === 'audio' ? 'audio node' : `${name.slice(4)} node`} takes`, '  Props:');
        for (const [prop, d] of Object.entries(set.properties)) lines.push(`    ${prop}: ${d.kind}${d.default !== undefined ? ` (default ${JSON.stringify(d.default)})` : ''}`);
        lines.push('  Commands:');
        for (const [command, { args }] of Object.entries(set.commands)) lines.push(`    ${command}(${args.map((a) => a.key).join(', ')})`);
        lines.push('');
    }
    return lines.join('\n').trimEnd();
}

async function sharedSets(engine: MotionScriptServerEngine, components: ReadonlyMap<string, string>): Promise<Record<BaseName, Part>> {
    const { nodes: types } = await engine.vocabulary();
    return baseSets(await describeAll(engine, Object.keys(types).filter((key) => !components.has(key))));
}

/** A kind of value as it is written: each type on a line with its defaults, then what every field is. */
function kindText(name: string, kind: ValueKind3D): string[] {
    const object = (type: string | null, keys: readonly string[]) => {
        const defaults = { ...kind.defaults?.[''], ...(type !== null && kind.defaults?.[type]) };
        const parts = keys.map((key) => (key in defaults ? `${key} = ${JSON.stringify(defaults[key])}` : key));
        return `{ ${[...(type === null ? [] : [`type: ${JSON.stringify(type)}`]), ...parts].join(', ')} }`;
    };
    const own = kind.types ?? {};
    const lines = Object.entries(own).map(([type, keys]) => object(type, keys));
    if (kind.every) lines.push(kind.types ? `any of them also: ${object(null, kind.every)}` : object(null, kind.every));
    const head = lines.length === 0 ? kind.says ?? '' : `${kind.list ? 'a list of these' : kind.types ? 'one of these' : 'an object'}${kind.says ? `, or ${kind.says}` : ''}`;
    return [
        `  ${name}: ${head}`,
        ...lines.map((line) => `    ${line}`),
        ...Object.entries(kind.fields ?? {}).filter(([key]) => kind.every?.includes(key) || Object.values(own).some((keys) => keys.includes(key))).map(([key, says]) => `      ${key}: ${says}`),
    ];
}

/** One node type: its props and commands, under `--json` only what it adds to its base unless `all`. `origins`: the components by key, and the folder to name as where each is from. */
export async function describeType(engine: MotionScriptServerEngine, key: string, { all, origins }: { all?: boolean; origins: ReadonlyMap<string, string> }): Promise<Outcome> {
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
        lines.push(`  ${command}(${args.map((a) => `${a.key}: ${a.kind}${a.default !== undefined ? ` = ${JSON.stringify(a.default)}` : ''}`).join(', ')})`);
    }
    const valuesOf = (properties: Part['properties']) => {
        const values = valueKinds3D(Object.values(properties).map((d) => d.kind));
        return Object.keys(values).length > 0 && { values };
    };
    const { values } = valuesOf(type.properties) || {};
    if (values) lines.push('', 'Values, as a document writes them:', ...Object.entries(values).flatMap(([name, kind]) => kindText(name, kind)));
    const origin = origins.get(type.key);
    if (origin) lines.splice(1, 0, `From ${origin}/`);
    if (all) return { json: { ...type, ...(origin && { origin }), ...valuesOf(type.properties) }, text: lines.join('\n') };
    const base = baseOf(type);
    const { properties, commands, ...rest } = type;
    const own = ownPart({ properties, commands }, (await sharedSets(engine, origins))[base]);
    return { json: { ...rest, base, ...(origin && { origin }), ...own, ...valuesOf(own.properties) }, text: lines.join('\n') };
}

export async function nodes(ctx: Context): Promise<Outcome> {
    const { positionals, cwd, flags } = ctx.inv;
    const { engine, components } = await openEngine(projectOrDefault(cwd));
    const origins = new Map([...components.keys].map(([slug, key]) => [key, `components/${slug}`]));
    try {
        const key = positionals[0];
        const vocabulary = await engine.vocabulary();
        // From the engine's and kits' own types: a project's component never narrows what "shared" means.
        const bases = () => sharedSets(engine, origins);
        if (key === 'base') {
            const sets = await bases();
            return { json: { bases: sets }, text: baseText(sets) };
        }
        if (key) {
            return await describeType(engine, key, { all: flags.all, origins });
        }
        const list = [];
        const sets = flags.all ? null : await bases();
        const anyNode = new Set(vocabulary.commands);
        for (const nodeKey of Object.keys(vocabulary.nodes).sort()) {
            const type = await engine.nodeType(nodeKey);
            const origin = origins.get(nodeKey);
            const base = type && sets ? baseOf(type) : null;
            const commands = type && base && sets
                ? Object.keys(ownPart(type, sets[base]).commands).filter((c) => !anyNode.has(c))
                : vocabulary.nodes[nodeKey].commands;
            list.push({ key: nodeKey, ...(base && { base }), ...(origin && { origin }), ...(type?.within && { within: type.within }), commands });
        }
        for (const issue of components.issues) ctx.io.err(`${issue.severity}: ${issue.path}: ${issue.message}`);
        return {
            json: { nodes: list, commands: vocabulary.commands, ...(sets && { bases: sets }), ...(components.issues.length > 0 && { componentIssues: components.issues }) },
            text: [
                ...list.map((n) => `${n.key}${n.origin ? ` [${n.origin}]` : ''}${n.within ? ` (in ${n.within.join('/')})` : ''}: ${vocabulary.nodes[n.key].commands.join(', ')}`),
                '',
                `Commands on any node: ${vocabulary.commands.join(', ')}`,
                '`motionscript nodes <type>` shows a type\'s props and command arguments.',
            ].join('\n'),
        };
    } finally {
        await engine.close();
    }
}

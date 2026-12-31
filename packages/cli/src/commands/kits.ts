import { COMPONENTS_DIR, scanComponents } from '../components.js';
import type { Context } from '../context.js';
import { apply, changesTo, copyTarget, filesOf, readRecord, sharedFilesOf, valueOf, type CopyTarget } from '../kit-copies.js';
import { OURS } from '../kit-open.js';
import { engineDraws, openKitLibrary, readKitRecord, searchParts, type KitLibrary, type KitPart } from '../library-kits.js';
import { CliError, type Outcome } from '../output.js';
import path from 'node:path';
import { openEngine } from '../project.js';
import { describeType } from './nodes.js';

const PART_ID = /^(?:kit:)?([a-z0-9-]+\/[A-Za-z0-9]+)$/;
/** Pictures fetched for one search: the best answers, not every one. */
const PICTURES = 6;

/**
 * `kits`: what Motionscript's Library kits hold. `kits <words>…` searches them, once per argument, `kits <kit>/<part>`
 * describes one part. `motionscript add` copies one into a project.
 */
export async function kits(ctx: Context): Promise<Outcome> {
    const { positionals, cwd } = ctx.inv;
    const library = await openKitLibrary(ctx.env, (text) => ctx.io.err(text));
    const offered = library.index.items.filter((part) => !part.withdrawn);
    const usable = offered.filter((part) => engineDraws(part.engine));
    if (usable.length < offered.length) ctx.io.err(`note: ${offered.length - usable.length} kit parts need a newer @motionscript/cli and are left out.`);
    if (positionals.length === 0) return list(library, usable);
    if (positionals.length === 1) {
        const kit = library.index.kits.find((each) => each.id === positionals[0]);
        if (kit) return list({ ...library, index: { ...library.index, kits: [kit] } }, usable);
        const id = PART_ID.exec(positionals[0])?.[1];
        if (id) return show(library, requirePart(library, id), cwd, Boolean(ctx.inv.flags.all));
    }
    return search(library, usable, positionals, cwd);
}

function requirePart({ index }: KitLibrary, asked: string): KitPart {
    const id = PART_ID.exec(asked)?.[1];
    const part = index.items.find((each) => each.id === id && !each.withdrawn);
    if (!part) throw new CliError(`No kit part "${asked}".`, 'Find its id with `motionscript kits "<what it shows>"`.', 'UNKNOWN_KIT_PART');
    if (!engineDraws(part.engine)) throw new CliError(`${part.id} needs engine ${part.engine}.`, 'Update @motionscript/cli.', 'KITS_NEED_UPDATE');
    return part;
}

const kindWord = (kind: string) => (kind === 'component' ? '' : kind === 'asset' ? ' (file)' : ` (${kind})`);

/** Where this project's copies of our kits' parts are, by part. An editor's folder says so in each `node.json` alone. */
function copiesIn(cwd: string): Map<string, string> {
    const target = copyTarget(cwd);
    const found = scanComponents(target.root).flatMap(({ config, origin }) => {
        const kit = readKitRecord(config);
        return kit ? [[kit.id, origin] as const] : [];
    });
    const kept = Object.entries(readRecord(target).kits).flatMap(([kit, { from, parts }]) => (from === OURS ? Object.entries(parts).map(([key, { files }]) => [`${kit}/${key}`, Object.keys(files)[0]?.replace(/\/node\.tsx$/, '')] as const) : []));
    return new Map([...kept, ...found]);
}

function list({ index }: KitLibrary, usable: readonly KitPart[]): Outcome {
    const found = index.kits.map((kit) => ({
        id: kit.id,
        name: kit.name,
        line: kit.line,
        notes: kit.notes,
        parts: usable.filter((part) => part.kit === kit.id).map(({ id, kind, name, line }) => ({ id, kind, name, line })),
    }));
    return {
        json: { kits: found },
        text: [
            ...found.flatMap((kit) => [
                `${kit.name}: ${kit.line}`,
                ...kit.parts.map((part) => `  ${part.id}${kindWord(part.kind)}: ${part.name}. ${part.line}`),
                '',
            ]),
            '`motionscript kits <kit>/<part>` shows a part\'s props and commands, `motionscript add <kit>/<part>` copies it into this project and `motionscript add <kit>` the whole kit.',
        ].join('\n'),
    };
}

async function search(library: KitLibrary, usable: readonly KitPart[], asked: readonly string[], cwd: string): Promise<Outcome> {
    const answers = asked.map((find) => ({ find, parts: searchParts(usable, find) }));
    // Of each question's best answer before any one's second.
    const ranked = [0, 1, 2, 3, 4, 5].flatMap((rank) => answers.flatMap(({ parts }) => parts[rank] ?? []));
    const pictured = [...new Set(ranked)].slice(0, PICTURES);
    const pictures = new Map(await Promise.all(pictured.map(async (part) => [part.id, await library.picture(part)] as const)));
    const copies = copiesIn(cwd);
    const results = answers.map(({ find, parts }) => ({
        find,
        parts: parts.map((part) => ({
            id: part.id,
            kind: part.kind,
            name: part.name,
            line: part.line,
            ...(part.dimension && { dimension: part.dimension }),
            look: part.look,
            goodFor: part.goodFor,
            notFor: part.notFor,
            ...(part.commands && { commands: part.commands }),
            ...(pictures.get(part.id) && { picture: pictures.get(part.id) }),
            ...(copies.has(part.id) && { alreadyHere: copies.get(part.id) }),
        })),
    }));
    return {
        json: { results },
        text: results.map(({ find, parts }) => [
            `"${find}":${parts.length === 0 ? ' no part. Make it yourself.' : ''}`,
            ...parts.flatMap((part) => [
                `  ${part.id}${kindWord(part.kind)}${part.alreadyHere ? ` [${part.alreadyHere}]` : ''}: ${part.name}. ${part.line}`,
                `    look: ${part.look.join(', ') || 'plain'}${part.commands?.length ? `; moves: ${part.commands.join(', ')}` : ''}${part.notFor.length ? `; not for: ${part.notFor.join(', ')}` : ''}`,
                ...(part.picture ? [`    ${part.picture}`] : []),
            ]),
        ].join('\n')).join('\n'),
    };
}

const next = (part: KitPart) => `motionscript add ${part.id}`;

async function show(library: KitLibrary, part: KitPart, cwd: string, all: boolean): Promise<Outcome> {
    const picture = await library.picture(part);
    const about = { id: part.id, kind: part.kind, name: part.name, line: part.line, look: part.look, goodFor: part.goodFor, notFor: part.notFor, ...(picture && { picture }) };
    const head = [`${part.id} (${part.kind}): ${part.name}. ${part.line}`, `Look: ${part.look.join(', ') || 'plain'}`, ...(picture ? [picture] : [])];
    if (part.kind === 'asset') {
        const { fileName, mimeType, credit, licence } = await library.file(part);
        return {
            json: { ...about, fileName, mimeType, credit, licence, add: next(part) },
            text: [...head, `${fileName} (${mimeType}), ${credit}, ${licence}`, '', `Copy it here: ${next(part)}`].join('\n'),
        };
    }
    const source = await library.source(part);
    if (part.kind !== 'component') {
        const found = valueOf(source);
        if (!found) return { json: { ...about, appOnly: true }, text: [...head, '', 'It is made for the Motionscript app, and added there.'].join('\n') };
        const { value, use } = found;
        return { json: { ...about, use, value, add: next(part) }, text: [...head, `It is ${use}:`, JSON.stringify(value), '', `Copy it here: ${next(part)}`].join('\n') };
    }
    const copy = copiesIn(cwd).get(part.id);
    // Read off the built part, in a folder of its own, so looking at one leaves the project alone.
    const root = library.workDir(part);
    const target: CopyTarget = { mode: 'document', root, dir: COMPONENTS_DIR, publicDir: 'public' };
    const shared = part.shared ? await library.shared(part.kit) : null;
    for (const change of changesTo(target, { ...filesOf(target, part.kit, source), ...sharedFilesOf(target, { id: part.kit, name: '', line: '', parts: [], shared }) })) if (change.state !== 'same') apply(target, change);
    const { engine, components } = await openEngine({ root, mode: 'document', documentPath: null, publicDir: path.join(root, 'public') });
    try {
        const broken = components.issues.find((issue) => issue.severity === 'error');
        if (broken) throw new CliError(`${part.id} does not load here: ${broken.message}`, 'Update @motionscript/cli.', 'KITS_NEED_UPDATE');
        const described = await describeType(engine, part.key, { all, origins: new Map([[part.key, '']]) });
        return {
            json: {
                ...about,
                ...(part.camera && { camera: part.camera }),
                ...(copy ? { alreadyHere: copy } : { add: next(part) }),
                ...(described.json as object),
            },
            text: [
                ...head,
                ...(part.camera ? [`A canvas3d that shows it whole: ${JSON.stringify(part.camera)}`] : []),
                copy ? `Already here, in ${copy}/` : `Copy it here: ${next(part)}`,
                '',
                described.text,
            ].join('\n'),
        };
    } finally {
        await engine.close();
    }
}

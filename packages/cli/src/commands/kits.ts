import fs from 'node:fs';
import path from 'node:path';
import { NODE_ENTRY } from '@motionscript/server';
import { componentNames, COMPONENTS_DIR, NODE_CONFIG_FILE, scanComponents, type ScannedComponent } from '../components.js';
import type { Context } from '../context.js';
import { engineDraws, FOLDER_KINDS, kitRecord, openKitLibrary, readKitRecord, searchParts, withNeeds, type KitComponent, type KitLibrary, type KitPart } from '../library-kits.js';
import { CliError, type Outcome } from '../output.js';
import { openEngine, resolveProject, type Project } from '../project.js';
import { describeType, projectOrDefault } from './nodes.js';

const PART_ID = /^(?:kit:)?([a-z0-9-]+\/[A-Za-z0-9]+)$/;
/** Pictures fetched for one search: the best answers, not every one. */
const PICTURES = 6;

/**
 * `kits`: what Motionscript's Library kits hold. `kits <words>…` searches them, once per argument, `kits <kit>/<part>`
 * describes one part, `kits add <kit>/<part>…` copies parts into this folder.
 */
export async function kits(ctx: Context): Promise<Outcome> {
    const { positionals, cwd } = ctx.inv;
    const library = await openKitLibrary(ctx.env, (text) => ctx.io.err(text));
    if (positionals[0] === 'add') return add(ctx, library, positionals.slice(1));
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

const copiesIn = (root: string) => scanComponents(root).flatMap((component) => {
    const kit = readKitRecord(component.config);
    return kit ? [{ ...kit, component }] : [];
});

function list({ index }: KitLibrary, usable: readonly KitPart[]): Outcome {
    const found = index.kits.map((kit) => ({
        id: kit.id,
        name: kit.name,
        line: kit.line,
        notes: kit.notes,
        parts: usable.filter((part) => part.kit === kit.id && FOLDER_KINDS.has(part.kind)).map(({ id, kind, name, line }) => ({ id, kind, name, line })),
        appOnly: usable.filter((part) => part.kit === kit.id && !FOLDER_KINDS.has(part.kind)).map(({ id, kind, name }) => ({ id, kind, name })),
    }));
    return {
        json: { kits: found },
        text: [
            ...found.flatMap((kit) => [
                `${kit.name}: ${kit.line}`,
                ...kit.parts.map((part) => `  ${part.id}${part.kind === 'asset' ? ' (file)' : ''}: ${part.name}. ${part.line}`),
                ...(kit.appOnly.length > 0 ? [`  In the app only: ${kit.appOnly.map((part) => `${part.name} (${part.kind})`).join(', ')}`] : []),
                '',
            ]),
            '`motionscript kits <kit>/<part>` shows a part\'s props and commands, `motionscript kits add <kit>/<part>` copies it into this folder.',
        ].join('\n'),
    };
}

async function search(library: KitLibrary, usable: readonly KitPart[], asked: readonly string[], cwd: string): Promise<Outcome> {
    const here = usable.filter((part) => FOLDER_KINDS.has(part.kind));
    const elsewhere = usable.filter((part) => !FOLDER_KINDS.has(part.kind));
    const answers = asked.map((find) => ({ find, parts: searchParts(here, find), appOnly: searchParts(elsewhere, find, 3) }));
    // Of each question's best answer before any one's second.
    const ranked = [0, 1, 2, 3, 4, 5].flatMap((rank) => answers.flatMap(({ parts }) => parts[rank] ?? []));
    const pictured = [...new Set(ranked)].slice(0, PICTURES);
    const pictures = new Map(await Promise.all(pictured.map(async (part) => [part.id, await library.picture(part)] as const)));
    const copies = new Map(copiesIn(projectOrDefault(cwd).root).map((copy) => [copy.id, copy.component.origin]));
    const results = answers.map(({ find, parts, appOnly }) => ({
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
        ...(appOnly.length > 0 && { appOnly: appOnly.map(({ id, kind, name }) => ({ id, kind, name })) }),
    }));
    return {
        json: { results },
        text: results.map(({ find, parts, appOnly }) => [
            `"${find}":${parts.length === 0 ? ' no part. Make it yourself.' : ''}`,
            ...parts.flatMap((part) => [
                `  ${part.id}${part.alreadyHere ? ` [${part.alreadyHere}]` : ''}: ${part.name}. ${part.line}`,
                `    look: ${part.look.join(', ') || 'plain'}${part.commands?.length ? `; moves: ${part.commands.join(', ')}` : ''}${part.notFor.length ? `; not for: ${part.notFor.join(', ')}` : ''}`,
                ...(part.picture ? [`    ${part.picture}`] : []),
            ]),
            ...(appOnly ? [`  In the app only: ${appOnly.map((part) => `${part.name} (${part.kind})`).join(', ')}`] : []),
        ].join('\n')).join('\n'),
    };
}

/** A part's folder as it is copied, without the record of where it came from. */
function writeComponent(dir: string, { source, files, config }: KitComponent, record?: string): void {
    const all = { ...files, [NODE_ENTRY]: source };
    for (const [rel, text] of Object.entries(all)) {
        const file = path.resolve(dir, rel);
        if (!file.startsWith(path.resolve(dir) + path.sep)) throw new CliError(`The kit part names a file outside its folder: ${rel}`, undefined, 'KITS_NOT_TRUSTED');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
    }
    if (config || record) fs.writeFileSync(path.join(dir, NODE_CONFIG_FILE), `${JSON.stringify({ ...config, ...(record && { kit: record }) }, null, 2)}\n`);
}

const next = (part: KitPart) => `motionscript kits add ${part.id}`;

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
    if (part.kind !== 'component') {
        return {
            json: { ...about, appOnly: true },
            text: [...head, '', `A ${part.kind} is added in the Motionscript app; a folder has no place for one.`].join('\n'),
        };
    }
    const copy = copiesIn(projectOrDefault(cwd).root).find((each) => each.id === part.id)?.component;
    // Read off the built part, in a folder of its own, so looking at one leaves the project alone.
    const root = library.workDir(part);
    const dir = path.join(root, COMPONENTS_DIR, componentNames(part.key).slug);
    if (!fs.existsSync(path.join(dir, NODE_ENTRY))) writeComponent(dir, await library.component(part));
    const { engine, components } = await openEngine({ root, mode: 'document', documentPath: null, publicDir: path.join(root, 'public') });
    try {
        const broken = components.issues.find((issue) => issue.severity === 'error');
        if (broken) throw new CliError(`${part.id} does not load here: ${broken.message}`, 'Update @motionscript/cli.', 'KITS_NEED_UPDATE');
        const described = await describeType(engine, part.key, { all, origins: new Map([[part.key, '']]) });
        return {
            json: {
                ...about,
                ...(part.camera && { camera: part.camera }),
                ...(copy ? { alreadyHere: copy.origin } : { add: next(part) }),
                ...(described.json as object),
            },
            text: [
                ...head,
                ...(part.camera ? [`A canvas3d that shows it whole: ${JSON.stringify(part.camera)}`] : []),
                copy ? `Already here, in ${copy.origin}/` : `Copy it here: ${next(part)}`,
                '',
                described.text,
            ].join('\n'),
        };
    } finally {
        await engine.close();
    }
}

interface Added {
    id: string;
    name: string;
    kind: string;
    /** A component's node type. */
    type?: string;
    folder?: string;
    /** A file as a document names it. */
    src?: string;
    camera?: Record<string, unknown>;
    credit?: string;
    alreadyHere?: true;
    /** The copy here is of an older version. */
    older?: true;
}

async function add(ctx: Context, library: KitLibrary, asked: readonly string[]): Promise<Outcome> {
    if (asked.length === 0) throw new CliError('Name a part: `motionscript kits add architecture/trussBridge`.', 'Find its id with `motionscript kits "<what it shows>"`.', 'INVALID_OPTION');
    const project = resolveProject(ctx.inv.cwd, undefined, true);
    if (project.mode === 'code') {
        throw new CliError('A code project names its node types in src/project.ts; kit parts go into a document project.', 'Run this in a folder with a video.json, or start one with `motionscript init <dir>`.', 'NOT_SUPPORTED');
    }
    const parts = withNeeds(library.index, asked.map((id) => requirePart(library, id).id));
    const other = parts.find((part) => !FOLDER_KINDS.has(part.kind));
    if (other) throw new CliError(`${other.id} is a ${other.kind}; a folder has no place for one.`, 'Add it in the Motionscript app, or write the look into the document yourself.', 'NOT_SUPPORTED');

    // Everything is fetched, and every clash found, before anything is written.
    const force = Boolean(ctx.inv.flags.force);
    const found = scanComponents(project.root);
    const work = await Promise.all(parts.map((part) => (part.kind === 'component' ? componentCopy(library, part, project, found, force) : fileCopy(library, part, project))));
    const added = work.map((copy) => copy());
    return {
        json: { added },
        text: [
            ...added.map((copy) => copy.alreadyHere
                ? `${copy.name} is already here: ${copy.folder ? `${copy.folder}/ (node type "${copy.type}")` : copy.src}.${copy.older ? ' The kit has a newer version; --force replaces this copy, with any changes made to it.' : ''}`
                : copy.folder
                    ? `Copied ${copy.name} to ${copy.folder}/ (node type "${copy.type}").${copy.camera ? ` It goes in a canvas3d; ${JSON.stringify(copy.camera)} shows it whole.` : ''}`
                    : `Copied ${copy.name} to public/${copy.src} (${copy.credit}).`),
            ...(added.some((copy) => copy.type) ? ['', `\`motionscript nodes ${added.find((copy) => copy.type)!.type}\` shows its props and commands. The copy is this project's own: change its code freely.`] : []),
        ].join('\n'),
    };
}

async function componentCopy(library: KitLibrary, part: KitPart, project: Project, found: readonly ScannedComponent[], force: boolean): Promise<() => Added> {
    const answer = (origin: string, type: string): Added => ({ id: part.id, name: part.name, kind: part.kind, type, folder: origin, ...(part.camera && { camera: part.camera }) });
    const here = found.find((each) => readKitRecord(each.config)?.id === part.id);
    if (here && !force) {
        const older = readKitRecord(here.config)!.version !== part.version;
        return () => ({ ...answer(here.origin, here.key ?? part.key), alreadyHere: true, ...(older && { older }) });
    }
    const slug = here?.slug ?? componentNames(part.key).slug;
    const dir = path.join(project.root, COMPONENTS_DIR, slug);
    const holder = found.find((each) => each !== here && each.key === part.key);
    if (holder || (!here && fs.existsSync(dir))) {
        throw new CliError(
            holder ? `${holder.origin}/ already declares the node type "${part.key}".` : `${COMPONENTS_DIR}/${slug}/ already exists and is not a copy of ${part.id}.`,
            'Rename that component and its key, then add the part again.',
            'ALREADY_EXISTS',
        );
    }
    const component = await library.component(part);
    return () => {
        if (here) fs.rmSync(dir, { recursive: true, force: true });
        writeComponent(dir, component, kitRecord(part));
        return answer(`${COMPONENTS_DIR}/${slug}`, component.key);
    };
}

async function fileCopy(library: KitLibrary, part: KitPart, project: Project): Promise<() => Added> {
    const { bytes, fileName, credit } = await library.file(part);
    const src = `kits/${part.kit}/${path.basename(fileName)}`;
    const file = path.join(project.publicDir, src);
    return () => {
        const alreadyHere = fs.existsSync(file) && fs.readFileSync(file).equals(bytes);
        if (!alreadyHere) {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, bytes);
        }
        return { id: part.id, name: part.name, kind: part.kind, src, credit, ...(alreadyHere && { alreadyHere }) };
    };
}

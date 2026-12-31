import { scanComponents, type ScannedComponent } from '../components.js';
import type { Context } from '../context.js';
import { apply, changesTo, copyTarget, filesOf, partSlug, readRecord, recorded, sharedFilesOf, valueOf, writeIndex, writeRecord, type CopyTarget, type FileChange, type KitRecord } from '../kit-copies.js';
import { noticeText, openKits, OURS, outsideNotice, type OpenedKit } from '../kit-open.js';
import { versionOf, type SourcePart } from '../kit-source.js';
import { kitRecord, readKitRecord } from '../library-kits.js';
import { CliError, type Outcome } from '../output.js';

interface Added {
    id: string;
    name: string;
    kind: string;
    /** A component's node type. */
    type?: string;
    /** Where it is, from the project's root. */
    path: string;
    /** What a part that is no component is used as. */
    use?: string;
    /** A file as a document names it. */
    src?: string;
    camera?: Record<string, unknown>;
    credit?: string;
    alreadyHere?: true;
    /** The kit has another version now. */
    older?: true;
}

/** `add <address>…`: copies kit parts into this project, ours by id and anyone's by address. */
export async function add(ctx: Context): Promise<Outcome> {
    const { positionals, flags, cwd } = ctx.inv;
    if (positionals.length === 0) throw new CliError('Name a part or a kit: `motionscript add geography/geoGlobe`.', 'Find one with `motionscript kits "<what it shows>"`.', 'INVALID_OPTION');
    const target = copyTarget(cwd);
    const record = readRecord(target);
    const kits = await openKits(ctx, positionals);

    // Every clash is found, and the question asked, before anything is written.
    const own = target.mode === 'document' ? scanComponents(target.root) : [];
    const work = kits.map((kit) => planned(target, kit, record.kits[kit.id], own));
    for (const { kit, changes } of work) {
        if (kit.from === OURS || !changes.some(({ state }) => state === 'new')) continue;
        const notice = outsideNotice(kit, changes.map(({ file }) => file));
        if (flags.yes) continue;
        if (!ctx.io.ask) throw new CliError(noticeText(notice), 'Ask the person whose project this is; once they agree, run it again with --yes.', 'NOT_CHECKED', 1, { notice });
        ctx.io.err(noticeText(notice));
        if (!await ctx.io.ask('Add it?')) return { json: { added: [] }, text: 'Nothing was added.', exitCode: 1 };
    }

    const left = work.flatMap(({ appOnly }) => appOnly.map(({ id, name, kind }) => ({ id, name, kind })));
    const added = work.flatMap(({ kit, held, fresh, loose, changes, shared, appOnly }) => {
        for (const change of changes) if (change.state === 'new') apply(target, change);
        if (fresh.length > 0) {
            const next: KitRecord = held ?? { from: kit.from, parts: {} };
            if (kit.pin) next.pin = kit.pin;
            if (kit.shared && !next.shared) next.shared = recorded(shared, versionOf(kit.shared));
            for (const { part, files } of fresh) next.parts[part.key] = recorded(files, part.version);
            record.kits[kit.id] = next;
        }
        return kit.asked.filter((part) => !appOnly.includes(part)).map((part): Added => {
            const isNew = fresh.some((each) => each.part === part);
            const copy = loose.get(part);
            const version = copy?.version ?? held?.parts[part.key]?.version;
            const src = part.kind === 'asset' ? `kits/${kit.id}/${Object.keys(part.files)[0]}` : undefined;
            const use = valueOf(part)?.use;
            const base = `${target.dir}/${kit.id}/${partSlug(part)}`;
            return {
                id: part.id, name: part.name, kind: part.kind,
                path: src ? `${target.publicDir}/${src}` : part.kind === 'component' ? copy?.origin ?? base : `${base}.${target.mode === 'code' ? 'ts' : 'json'}`,
                ...(part.kind === 'component' && { type: part.key }),
                ...(use && { use }), ...(src && { src }), ...(part.camera && { camera: part.camera }), ...(part.credit && { credit: part.credit }),
                ...(!isNew && { alreadyHere: true as const, ...(version !== part.version && { older: true as const }) }),
            };
        });
    });
    if (work.some(({ fresh }) => fresh.length > 0)) {
        writeRecord(target, record);
        writeIndex(target, record);
    }
    const type = added.find((each) => each.type && !each.alreadyHere)?.type;
    return {
        json: { added, ...(left.length > 0 && { left }) },
        text: [
            ...added.map(line),
            ...left.map(({ name, kind }) => `Left out ${name}: a ${kind} only the Motionscript app can use.`),
            ...(type ? ['', target.mode === 'code' ? `Give the engine \`nodes\` from ./${target.dir}. The code is this project's own: change it freely.` : `\`motionscript nodes ${type}\` shows its props and commands. The copy is this project's own: change its code freely.`] : []),
        ].join('\n'),
    };
}

function line(each: Added): string {
    const what = each.type ? ` (node type "${each.type}")` : each.use ? ` (${each.use})` : each.credit ? ` (${each.credit})` : '';
    if (each.alreadyHere) return `${each.name} is already here: ${each.path}${what}.${each.older ? ' The kit has a newer version: `motionscript update` shows what changed.' : ''}`;
    return `Added ${each.name}: ${each.path}${what}.${each.camera ? ` It goes in a canvas3d; ${JSON.stringify(each.camera)} shows it whole.` : ''}`;
}

interface Planned {
    kit: OpenedKit;
    held: KitRecord | undefined;
    /** The parts that are not here yet. */
    fresh: Array<{ part: SourcePart; files: Record<string, Buffer> }>;
    /** Copies an editor wrote, which say in their `node.json` alone what they are of. */
    loose: Map<SourcePart, { origin: string; version: string }>;
    shared: Record<string, Buffer>;
    changes: FileChange[];
    /** What the rest of the kit goes without here. */
    appOnly: SourcePart[];
}

function planned(target: CopyTarget, kit: OpenedKit, held: KitRecord | undefined, own: readonly ScannedComponent[]): Planned {
    if (held && address(held.from) !== address(kit.from)) {
        throw new CliError(`This project already has a kit called "${kit.id}", from ${held.from}.`, `Delete ${target.dir}/${kit.id}/ and its entry in ${target.dir}/kits.json first.`, 'ALREADY_EXISTS');
    }
    const loose: Planned['loose'] = new Map(kit.from !== OURS ? [] : kit.asked.flatMap((part) => {
        const copy = held?.parts[part.key] ? undefined : own.find((each) => readKitRecord(each.config)?.id === part.id);
        return copy ? [[part, { origin: copy.origin, version: readKitRecord(copy.config)!.version }] as const] : [];
    }));
    const missing = kit.asked.filter((part) => !held?.parts[part.key] && !loose.has(part)).map((part) => ({ part, files: filesOf(target, kit.id, part, kitRecord(part)) }));
    const fresh = missing.filter(({ files }) => Object.keys(files).length > 0);
    const appOnly = missing.flatMap(({ part, files }) => (Object.keys(files).length === 0 ? part : []));
    if (appOnly.length === kit.asked.length) throw new CliError(`${appOnly[0].id} is a ${appOnly[0].kind} only the Motionscript app can use.`, 'Add it there, or write the look yourself.', 'NOT_SUPPORTED');
    const shared = sharedFilesOf(target, kit);
    // The parts of a kit are on one version of what they share: a new part cannot bring another.
    if (fresh.some(({ part }) => part.shared) && held?.shared && held.shared.version !== versionOf(kit.shared!)) {
        throw new CliError(`${fresh[0].part.id} needs a newer version of the code its kit shares than the one here.`, `Run \`motionscript update ${kit.id}\` first, then add it.`, 'KIT_NEEDS_UPDATE');
    }
    const changes = [...fresh.flatMap(({ files }) => changesTo(target, files)), ...(fresh.some(({ part }) => part.shared) && !held?.shared ? changesTo(target, shared) : [])];
    const taken = changes.find(({ state }) => state === 'edited');
    if (taken) throw new CliError(`${taken.file} is already there and is no copy of ${kit.id}.`, 'Move it, then add the part again.', 'ALREADY_EXISTS');
    for (const { part } of fresh) {
        const holder = part.kind === 'component' && own.find((each) => each.key === part.key);
        if (holder) throw new CliError(`${holder.origin}/ already declares the node type "${part.key}".`, 'Rename that component and its key, then add the part again.', 'ALREADY_EXISTS');
    }
    return { kit, held, fresh, loose, shared, changes, appOnly };
}

/** One repository at another tag is still the same kit. */
const address = (from: string) => from.replace(/#.*$/, '').toLowerCase();

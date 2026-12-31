import type { Context } from '../context.js';
import { apply, changesTo, copyTarget, diffText, filesOf, readRecord, recorded, sharedFilesOf, writeIndex, writeRecord, type FileChange } from '../kit-copies.js';
import { noticeText, openKits, OURS, outsideNotice, type OpenedKit } from '../kit-open.js';
import { contentHash, versionOf } from '../kit-source.js';
import { kitRecord } from '../library-kits.js';
import { CliError, type Outcome } from '../output.js';
import { parseAddress } from '../kit-address.js';

interface KitUpdate {
    kit: string;
    from: string;
    files: Array<{ file: string; state: FileChange['state']; diff?: string; done: boolean }>;
}

const WORDS = { new: 'New', changed: 'Changed', removed: 'Gone from the kit', edited: 'Changed, and edited here', same: '' } as const;

/**
 * `update [kit|address]…`: the newest version of the kits this project copied from. It shows every change first. A file
 * nobody touched is replaced once that is agreed to; one that was edited here only if it is agreed to by itself, or
 * with `--force`.
 */
export async function update(ctx: Context): Promise<Outcome> {
    const { positionals, flags, cwd } = ctx.inv;
    const target = copyTarget(cwd);
    const record = readRecord(target);
    const known = Object.keys(record.kits);
    if (known.length === 0) throw new CliError('Nothing here was copied from a kit.', 'Add a part with `motionscript add <kit>/<part>`.', 'NO_KITS');
    const updates: KitUpdate[] = [];
    const gone: string[] = [];
    for (const [id, asked] of wanted(positionals, record.kits)) {
        const held = record.kits[id];
        const ours = held.from === OURS;
        const kit = await newest(ctx, id, asked ?? held.from, Object.keys(held.parts), gone);
        if (kit.id !== id) throw new CliError(`${kit.from} is now a kit called "${kit.id}".`, `Add it anew, and delete ${target.dir}/${id}/.`, 'UNKNOWN_KIT');
        const parts = kit.asked.map((part) => ({ part, files: filesOf(target, id, part, kitRecord(part)) }));
        const shared = sharedFilesOf(target, kit);
        // A file edited here that the kit has not changed since is nobody's news.
        const news = (files: Record<string, Buffer>, was: Record<string, string> = {}) =>
            changesTo(target, files, was).filter(({ file, state, after }) => state !== 'same' && !(state === 'edited' && after && was[file] === contentHash(file, after)));
        const changes = [...parts.flatMap(({ part, files }) => news(files, held.parts[part.key]?.files)), ...news(shared, held.shared?.files)];
        const report: KitUpdate = { kit: id, from: kit.from, files: changes.map((change) => ({ file: change.file, state: change.state, diff: diffText(change), done: false })) };
        updates.push(report);
        const take = new Set<FileChange>();
        const plain = changes.filter(({ state }) => state !== 'edited');
        const edited = changes.filter(({ state }) => state === 'edited');
        if (ctx.io.ask && !flags.yes && !flags.json && changes.length > 0) {
            ctx.io.err([`${kit.name} (${kit.from})`, ...changes.flatMap((change) => ['', `${WORDS[change.state]}: ${change.file}`, diffText(change)])].join('\n'));
            if (!ours) ctx.io.err(`\n${noticeText(outsideNotice(kit, []))}`);
            if (plain.length > 0 && await ctx.io.ask(`Replace the ${plain.length} file${plain.length === 1 ? '' : 's'} nobody edited here?`)) plain.forEach((change) => take.add(change));
            for (const change of edited) if (flags.force || await ctx.io.ask(`Replace ${change.file}, with the edits made to it here?`)) take.add(change);
        } else if (flags.yes) {
            plain.forEach((change) => take.add(change));
            if (flags.force) edited.forEach((change) => take.add(change));
        }
        // All or none of what nobody edited: half a kit does not run.
        if (plain.some((change) => !take.has(change)) || (changes.length > 0 && take.size === 0 && plain.length > 0)) continue;
        for (const change of take) apply(target, change);
        report.files.forEach((file, i) => (file.done = take.has(changes[i])));
        const kept = new Set(edited.filter((change) => !take.has(change)).map(({ file }) => file));
        for (const { part, files } of parts) held.parts[part.key] = recorded(files, part.version, held.parts[part.key]?.files, kept);
        if (kit.shared) held.shared = recorded(shared, versionOf(kit.shared), held.shared?.files, kept);
        held.from = kit.from;
        if (kit.pin) held.pin = kit.pin;
    }
    writeRecord(target, record);
    writeIndex(target, record);
    const waiting = updates.some(({ files }) => files.some((file) => !file.done && file.state !== 'edited'));
    const left = updates.flatMap(({ files }) => files.filter((file) => !file.done && file.state === 'edited'));
    return {
        json: { updates: updates.map(({ files, ...rest }) => ({ ...rest, upToDate: files.length === 0, files })), ...(gone.length > 0 && { noLongerOffered: gone }), ...(waiting && { next: 'motionscript update --yes' }) },
        text: [
            ...updates.flatMap(({ kit, files }) => (files.length === 0
                ? [`${kit}: up to date.`]
                : [`${kit}:`, ...files.map(({ file, state, done }) => `  ${done ? 'Replaced' : WORDS[state]}: ${file}`)])),
            ...(waiting && !ctx.io.ask ? ['', ...updates.flatMap(({ files }) => files.filter((file) => !file.done).map((file) => file.diff ?? '')), '', 'Nothing was replaced. `motionscript update --yes` replaces what nobody edited here.'] : []),
            ...(left.length > 0 ? ['', `Kept as edited here: ${left.map(({ file }) => file).join(', ')}. Bring the change in by hand, or replace them with --force.`] : []),
            ...(gone.length > 0 ? ['', `No longer offered, and left as they are: ${gone.join(', ')}.`] : []),
        ].join('\n'),
    };
}

/** The kits `asked` names, each with the address to read where it was given one. */
function wanted(asked: readonly string[], kits: Record<string, { from: string }>): Array<[string, string | null]> {
    if (asked.length === 0) return Object.keys(kits).map((id) => [id, null]);
    return asked.map((each) => {
        const address = parseAddress(each);
        const plain = (from: string) => from.replace(/#.*$/, '').toLowerCase();
        const id = address ? Object.keys(kits).find((kit) => plain(kits[kit].from) === plain(each)) : each.split('/')[0];
        if (!id || !Object.hasOwn(kits, id)) throw new CliError(`Nothing here is from "${each}".`, `There is ${Object.keys(kits).join(', ')}.`, 'UNKNOWN_KIT');
        return [id, address ? each : null];
    });
}

/** A kit's parts of `keys` as they are now; one that is no longer offered goes to `gone` and stays as it is. */
async function newest(ctx: Context, id: string, from: string, keys: readonly string[], gone: string[]): Promise<OpenedKit> {
    if (from !== OURS) {
        const [kit] = await openKits(ctx, [from]);
        gone.push(...keys.filter((key) => !kit.parts.some((part) => part.key === key)).map((key) => `${id}/${key}`));
        const asked = kit.parts.filter((part) => keys.includes(part.key));
        return { ...kit, asked, shared: asked.some((part) => part.shared) ? kit.shared : null };
    }
    const found: OpenedKit[] = [];
    for (const key of keys) {
        try {
            found.push(...(await openKits(ctx, [`${id}/${key}`])).filter((kit) => kit.id === id));
        } catch (error) {
            if ((error as CliError).code !== 'UNKNOWN_KIT_PART') throw error;
            gone.push(`${id}/${key}`);
        }
    }
    if (found.length === 0) return { id, name: id, line: '', from, parts: [], asked: [], shared: null };
    const asked = [...new Map(found.flatMap((kit) => kit.asked).filter((part) => keys.includes(part.key)).map((part) => [part.key, part])).values()];
    return { ...found[0], asked, parts: asked, shared: found.find((kit) => kit.shared)?.shared ?? null };
}

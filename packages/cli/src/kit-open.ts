import type { Context } from './context.js';
import { fetchKit, parseAddress, type KitAddress } from './kit-address.js';
import { reaching, readKitSource, strayImports, type Files, type SourceKit, type SourcePart } from './kit-source.js';
import { engineDraws, openKitLibrary, withNeeds, type KitLibrary } from './library-kits.js';
import { CliError } from './output.js';

/** What `from` of a kit's record says for one of ours. */
export const OURS = 'motionscript';

/** A kit ready to be copied, whoever made it. */
export interface OpenedKit extends SourceKit {
    from: string;
    pin?: string;
    /** The parts that were named, with what they need; all of them where the kit was. */
    asked: SourcePart[];
}

const PART_ID = /^(?:kit:)?([a-z0-9-]+)(?:\/([A-Za-z0-9-]+))?$/;

const noPart = (asked: string) => new CliError(`No kit part "${asked}".`, 'Find its id with `motionscript kits "<what it shows>"`.', 'UNKNOWN_KIT_PART');

/** Opens every kit `addresses` name: ours by id, anyone else's by address. Only what was asked for is fetched of ours. */
export async function openKits(ctx: Context, addresses: readonly string[]): Promise<OpenedKit[]> {
    const ours: string[] = [];
    const others: KitAddress[] = [];
    for (const each of addresses) {
        const address = parseAddress(each);
        if (address) others.push(address);
        else if (PART_ID.test(each)) ours.push(each);
        else throw new CliError(`"${each}" is not a kit.`, 'Name one of ours (`geography`, `geography/geoGlobe`), a repository (`github:owner/repo`) or the address of a kit.json.', 'INVALID_OPTION');
    }
    const library = ours.length > 0 ? await openKitLibrary(ctx.env, (text) => ctx.io.err(text)) : null;
    const out = library ? await openOurs(library, ours) : [];
    for (const address of others) out.push(await openOther(ctx, address));
    return out;
}

async function openOurs(library: KitLibrary, asked: readonly string[]): Promise<OpenedKit[]> {
    const { index } = library;
    const offered = index.items.filter((part) => !part.withdrawn);
    const ids = asked.flatMap((each) => {
        const [, kit, key] = PART_ID.exec(each)!;
        const camel = key?.replace(/-([a-z0-9])/g, (_, char: string) => char.toUpperCase());
        const found = offered.filter((part) => part.kit === kit && (!key || part.key === key || part.key === camel));
        if (found.length === 0) throw noPart(each);
        // A whole kit is what this engine draws of it; a part asked for by name is that part.
        const usable = key ? found : found.filter((part) => engineDraws(part.engine));
        const old = usable.find((part) => !engineDraws(part.engine));
        if (old || usable.length === 0) throw new CliError(`${each} needs engine ${(old ?? found[0]).engine}.`, 'Update @motionscript/cli.', 'KITS_NEED_UPDATE');
        return usable.map((part) => part.id);
    });
    const parts = withNeeds(index, ids);
    return Promise.all([...new Set(parts.map((part) => part.kit))].map(async (id) => {
        const kit = index.kits.find((each) => each.id === id)!;
        const own = await Promise.all(parts.filter((part) => part.kit === id).map((part) => library.source(part)));
        return { id, name: kit.name, line: kit.line, from: OURS, parts: own, asked: own, shared: own.some((part) => part.shared) ? await library.shared(id) : null };
    }));
}

async function openOther(ctx: Context, address: KitAddress): Promise<OpenedKit> {
    const fetched = await fetchKit(address);
    await refuseBlocked(ctx, fetched.from);
    const { kit, problems } = readKitSource(fetched.files, fetched.from);
    const [broken] = problems.filter((problem) => !problem.minor && /\.json$|^[a-z0-9-]+$/.test(problem.path));
    if (broken && kit.parts.length === 0) throw new CliError(`${fetched.from}: ${broken.path}: ${broken.message}`, undefined, 'NOT_A_KIT');
    const named = fetched.part;
    const start = named === null ? kit.parts : kit.parts.filter((part) => part.key === named || part.key === named.replace(/-([a-z0-9])/g, (_, char: string) => char.toUpperCase()));
    if (start.length === 0) throw new CliError(`${fetched.from} has no part "${named}".`, `It has ${kit.parts.map((part) => part.key).join(', ') || 'none'}.`, 'UNKNOWN_KIT_PART');
    const asked = new Set<SourcePart>();
    const take = (part: SourcePart | undefined) => {
        if (!part || asked.has(part)) return;
        asked.add(part);
        for (const need of part.needs) take(kit.parts.find((each) => each.id === need));
    };
    start.forEach(take);
    return { ...kit, shared: [...asked].some((part) => part.shared) ? kit.shared : null, from: fetched.from, pin: fetched.pin, asked: [...asked] };
}

/** Our signed index also names kits found to do harm. With no connection to it there is nothing to go by, and the question is asked as always. */
async function refuseBlocked(ctx: Context, from: string): Promise<void> {
    const index = await openKitLibrary(ctx.env, () => {}).then((library) => library.index, () => null);
    const plain = (address: string) => address.toLowerCase().replace(/#.*$/, '');
    const hit = index?.blocked?.find((each) => plain(from) === plain(each.from) || plain(from).startsWith(`${plain(each.from).replace(/\/$/, '')}/`));
    if (hit) throw new CliError(`${from} is blocked: ${hit.why}`, 'Do not use it.', 'KIT_BLOCKED');
}

/** What a person has to know before code of a kit that is not ours is copied. */
export interface OutsideNotice {
    from: string;
    pin?: string;
    parts: number;
    /** How many of them run code. */
    code: number;
    files: string[];
    /** npm packages its code imports, which nothing here installs. */
    packages: string[];
    /** Files that reach for the network or the page. */
    reaches: string[];
}

export function outsideNotice(kit: OpenedKit, files: readonly string[]): OutsideNotice {
    const all: Array<[string, Files]> = [...kit.asked.map((part): [string, Files] => [part.key, part.files]), ...(kit.shared ? [['shared', kit.shared] as [string, Files]] : [])];
    return {
        from: kit.from,
        ...(kit.pin && { pin: kit.pin }),
        parts: kit.asked.length,
        code: kit.asked.filter((part) => part.kind === 'component' || part.kind === 'shader').length,
        files: [...files],
        packages: [...new Set(all.flatMap(([at, own]) => strayImports(own, at === 'shared' ? null : kit.shared)).map(({ specifier }) => specifier).filter((specifier) => !specifier.startsWith('.')))].sort(),
        reaches: all.flatMap(([at, own]) => reaching(own).map(({ file, word }) => `${at}/${file} (${word})`)),
    };
}

export function noticeText({ from, pin, parts, code, files, packages, reaches }: OutsideNotice): string {
    return [
        `Not checked by Motionscript: ${from}${pin ? ` at ${pin.slice(0, 12)}` : ''}`,
        code === 0
            ? `None of its ${parts} part${parts === 1 ? '' : 's'} runs code.`
            : `${code} of these ${parts} part${parts === 1 ? '' : 's'} run code, with the same access to this computer as the project's own. Only add it if you trust its author.`,
        ...files.map((file) => `  ${file}`),
        ...(packages.length ? [`It imports packages this command does not install: ${packages.join(', ')}`] : []),
        ...(reaches.length ? [`It reaches the network or the page, which a component may not: ${reaches.join(', ')}`] : []),
    ].join('\n');
}

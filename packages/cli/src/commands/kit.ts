import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeImage } from '@motionscript/server';
import type { Context } from '../context.js';
import { ofTheKit } from '../kit-address.js';
import { apply, changesTo, filesOf, sharedFilesOf, valueOf, type CopyTarget } from '../kit-copies.js';
import { hashOf, isText, KIT_FILE, readKitSource, type KitProblem, type SourceKit, type SourcePart } from '../kit-source.js';
import { CliError, type Outcome } from '../output.js';
import { openEngine } from '../project.js';

const [WIDTH, HEIGHT] = [480, 360];
const PAPER = '#F2F1EC';

type Node = { id: string; type: string; parentId: string | null; layerOrder: number; props: Record<string, unknown> };
/** How a part is drawn for its picture: `still.json` beside it says, or it is drawn as it comes. */
interface Scene {
    fill?: string;
    props?: Record<string, unknown>;
    /** A canvas3d's props. */
    view?: Record<string, unknown>;
    /** What a part that only draws inside another node is in: a curve in its axes. */
    parent?: { type: string; props?: Record<string, unknown> };
    /** What stands next to it, by the ids its props name. */
    beside?: Array<{ id: string; type: string; props?: Record<string, unknown> }>;
    /** What a surface, a sky or a 3D look is seen on in place of one box; a surface is worn by those with `wears`. */
    nodes?: Array<{ type: string; props?: Record<string, unknown>; wears?: boolean }>;
}

/** `kit check [dir]`: whether a kit can be given away: the rules ours are held to, and a picture of every part. */
export async function kit(ctx: Context): Promise<Outcome> {
    const { positionals: [action, at = '.'], cwd, flags } = ctx.inv;
    if (action !== 'check') throw new CliError(`Unknown \`kit ${action ?? ''}\`.`, '`motionscript kit check [dir]` checks a kit you made.', 'INVALID_OPTION');
    const dir = path.resolve(cwd, at);
    const files = Object.fromEntries(ofTheKit(readFolder(dir)));
    const { kit: found, problems } = readKitSource(files, at);
    const out = path.resolve(cwd, flags.out ?? path.join(dir, 'out', 'kit'));
    const pictures = problems.some((problem) => !problem.minor && problem.path.endsWith('.json')) ? [] : await draw(cwd, found, files, out, Boolean(flags.software), problems);
    const ok = problems.every((problem) => problem.minor);
    const pack = flags.pack && ok;
    if (pack) {
        const about = JSON.parse(files[KIT_FILE].toString('utf8')) as Record<string, unknown>;
        const listed = Object.keys(files).filter((file) => file !== KIT_FILE).sort().map((file) => [file, hashOf(files[file])]);
        fs.writeFileSync(path.join(dir, KIT_FILE), `${JSON.stringify({ ...about, files: Object.fromEntries(listed) }, null, 2)}\n`);
    }
    return {
        json: { ok, kit: { id: found.id, name: found.name }, parts: found.parts.map(({ id, kind, name }) => ({ id, kind, name })), problems, pictures, ...(pack && { packed: path.join(dir, KIT_FILE) }) },
        text: [
            `${found.name}: ${found.parts.length} part${found.parts.length === 1 ? '' : 's'}${ok ? ', ready to give away' : ''}.`,
            ...problems.map(({ path: file, message, minor }) => `  ${minor ? 'better' : 'error'} ${file}: ${message}`),
            ...(pictures.length ? ['', 'Look at each picture:', ...pictures.map(({ id, file }) => `  ${id} → ${file}`)] : []),
            ...(ok ? ['', pack
                ? `${KIT_FILE} lists every file now. Put the folder on a website and share the address of its ${KIT_FILE}. Run this again after every change.`
                : `Push it to a public GitHub repository, and anyone adds it with \`motionscript add github:<owner>/<repo>\`. For a website instead, run this with --pack.`] : []),
        ].join('\n'),
        exitCode: ok ? 0 : 1,
    };
}

function readFolder(dir: string, under = ''): Array<readonly [string, Buffer]> {
    if (!fs.existsSync(path.join(dir, under))) throw new CliError(`There is no folder ${dir}.`, undefined, 'NOT_A_KIT');
    return fs.readdirSync(path.join(dir, under), { withFileTypes: true }).flatMap((entry) => {
        const file = under + entry.name;
        if (entry.name.startsWith('.') || entry.name === 'node_modules' || file === 'out') return [];
        return entry.isDirectory() ? readFolder(dir, `${file}/`) : entry.isFile() ? [[file, fs.readFileSync(path.join(dir, file))] as const] : [];
    });
}

/** Draws every part that can be seen, each a scene of one document, and says which cannot be drawn or come out empty. */
async function draw(cwd: string, kit: SourceKit, files: Record<string, Buffer>, out: string, software: boolean, problems: KitProblem[]): Promise<Array<{ id: string; file: string }>> {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'motionscript-kit-'));
    // Data this project has of its own stands in for what is hosted, as it does for any document here.
    const data = path.join(cwd, 'public', 'data');
    if (fs.existsSync(data)) {
        fs.mkdirSync(path.join(root, 'public'));
        fs.symlinkSync(data, path.join(root, 'public', 'data'), 'junction');
    }
    const target: CopyTarget = { mode: 'document', root, dir: 'components', publicDir: 'public' };
    try {
        for (const part of kit.parts) for (const change of changesTo(target, filesOf(target, kit.id, part))) apply(target, change);
        for (const change of changesTo(target, sharedFilesOf(target, kit))) apply(target, change);
        const messages: string[] = [];
        const { engine, components } = await openEngine({ root, mode: 'document', documentPath: null, publicDir: path.join(root, 'public') }, { software, onMessage: ({ type, text }) => type === 'error' && messages.push(text), onIssue: (issue) => messages.push(String((issue as { message?: unknown }).message ?? issue)) });
        try {
            const back = (file: string) => file.replace(`components/${kit.id}/`, '');
            for (const issue of components.issues) problems.push({ path: back(issue.path), message: issue.message, ...(issue.severity !== 'error' && { minor: true }) });
            const pictures: Array<{ id: string; file: string }> = [];
            const broken = new Set(components.issues.filter((issue) => issue.severity === 'error').map((issue) => back(issue.path).split('/')[0]));
            for (const part of kit.parts) {
                const slug = slugOf(files, part);
                const nodes = scene(part, stillOf(files, slug));
                if (!nodes || [...broken].some((each) => each === slug || each === 'shared')) continue;
                messages.length = 0;
                try {
                    const { bytes } = await engine.renderImage({ document: page(nodes) as never, frame: 0, format: 'png' });
                    const { data } = await decodeImage(bytes);
                    const blank = isBlank(data);
                    if (blank) problems.push({ path: slug, message: 'Its picture is empty.', ...(part.kind !== 'component' && { minor: true }) });
                    const file = path.join(out, `${part.key}.png`);
                    fs.mkdirSync(out, { recursive: true });
                    fs.writeFileSync(file, bytes);
                    pictures.push({ id: part.id, file });
                    for (const message of new Set(messages)) problems.push({ path: slug, message });
                } catch (error) {
                    problems.push({ path: slug, message: `Cannot be drawn: ${(error as Error).message}` });
                }
            }
            return pictures;
        } finally {
            await engine.close();
        }
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

const isBlank = (data: ArrayLike<number>) => {
    for (let i = 4; i < data.length; i++) if (Math.abs(data[i] - data[i % 4]) > 2) return false;
    return true;
};

/** The folder a part is kept in, which need not be named by its key. */
const slugOf = (files: Record<string, Buffer>, part: SourcePart): string => {
    const items = (JSON.parse(files[KIT_FILE].toString('utf8')) as { items: string[] }).items;
    const own = Object.values(part.files)[0];
    return items.find((slug) => own ? Object.entries(files).some(([file, bytes]) => file.startsWith(`${slug}/`) && bytes === own) : slug.replace(/-([a-z0-9])/g, (_, char: string) => char.toUpperCase()) === part.key) ?? part.key;
};

function stillOf(files: Record<string, Buffer>, slug: string): Scene {
    const file = files[`${slug}/still.json`];
    try {
        return file && isText('still.json') ? JSON.parse(file.toString('utf8')) as Scene : {};
    } catch {
        return {};
    }
}

const node = (id: string, type: string, layerOrder: number, props: Record<string, unknown>, parentId: string | null = null): Node => ({ id, type, parentId, layerOrder, props });

const page = (nodes: Node[]) => ({
    kind: 'project', name: 'kit', fps: 30, viewport: { width: WIDTH, height: HEIGHT },
    tracks: [{ id: 'main', duration: 1, clip: { kind: 'composition', nodes, commands: [] } }],
});

const VIEW = { orbit: 35, elevation: 22, distance: 5, fov: 32 };

/** The nodes that show a part, or `null` for one nothing is seen of. */
export function scene(part: SourcePart, { fill, props = {}, view, parent, beside = [], nodes: own }: Scene): Node[] | null {
    const flat = (...nodes: Node[]) => [node('', 'canvas2d', 0, { width: WIDTH, height: HEIGHT, fill: fill ?? PAPER }), ...nodes];
    const stage = (of: Record<string, unknown>, ...nodes: Node[]) => [node('', 'canvas2d', 0, { width: WIDTH, height: HEIGHT, fill: fill ?? '#2a2c30' }), node('view', 'canvas3d', 1, { width: WIDTH, height: HEIGHT, ...VIEW, ...of }), ...nodes.map((each) => ({ ...each, parentId: each.parentId ?? 'view' }))];
    if (part.kind === 'component') {
        const in3d = /\bcomponent3d\s*\(/.test(part.files['node.tsx'].toString('utf8'));
        const inside = parent ? 'in' : null;
        const nodes = [
            ...(parent ? [node('in', parent.type, 1, parent.props ?? {})] : []),
            ...beside.map((each, i) => node(each.id, each.type, i, each.props ?? {}, inside)),
            node('it', part.key, beside.length + 1, in3d || view || parent ? props : { width: 320, height: 240, ...props }, inside),
        ];
        return in3d || view ? stage(view ?? {}, ...nodes) : flat(...nodes);
    }
    const value = valueOf(part)?.value as Record<string, unknown> | undefined;
    if (!value) return null;
    const box = (more: Record<string, unknown>) => node('it', 'box3d', 0, { width: 2, height: 2, depth: 2, ...more, ...props });
    const seen = (wearing: Record<string, unknown>, otherwise: Record<string, unknown>) => own?.map(({ wears, type, props: its }, i) => node(`n${i}`, type, i, { ...its, ...(wears && wearing) })) ?? [box(otherwise)];
    switch (part.kind) {
        case 'shader': {
            const scope = String(part.payload?.scope);
            if (scope === 'surface') return stage(view ?? {}, ...seen({ surface: value }, { surface: value }));
            if (scope === 'sky') return stage({ ...view, environment: { background: true, ...(view?.environment as object | undefined), ...value } }, ...seen({}, { fill: '#e8e8e8', metalness: 1, roughness: 0.1 }));
            if (scope === 'fill') return flat(node('it', 'rect', 1, { width: 400, height: 280, fill: value, ...props }));
            return scope === 'effect' ? flat(node('it', 'rect', 1, { width: 300, height: 200, fill: '#1F4E9C', effects: [value], ...props })) : null;
        }
        case 'look': return String(part.payload?.family) === 'material3d' ? stage(view ?? {}, box(value)) : stage(own ? { ...view, ...value } : { ...value, ...view }, ...seen({}, { fill: '#c9c7c2' }));
        case 'brush': return flat(node('it', 'path', 1, { width: 400, height: 280, data: 'M-0.36 0.16C-0.2 -0.34 -0.06 -0.34 0.02 0.02C0.1 0.36 0.24 0.3 0.36 -0.18', fill: null, stroke: { fill: '#1A2230', ...value }, ...props }));
        case 'path': return flat(node('it', 'path', 1, { width: 250, height: 250, ...value, ...props }));
        case 'layers': return Array.isArray(value.nodes) ? flat(...(value.nodes as Node[])) : null;
        default: return null;
    }
}

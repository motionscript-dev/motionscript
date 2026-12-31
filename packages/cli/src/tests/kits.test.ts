import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../cli.js';
import { engineDraws, readKitIndex, readKitRecord, searchParts, type KitIndex, type KitPart } from '../library-kits.js';

const pair = vi.hoisted(() => ({ keys: [] as Array<{ id: string; spki: string; local?: boolean }> }));
vi.mock('../kit-keys.js', () => ({ KIT_KEYS: pair.keys }));

const signer = generateKeyPairSync('ec', { namedCurve: 'P-256' });
pair.keys.push({ id: 'test', local: true, spki: signer.publicKey.export({ format: 'der', type: 'spki' }).toString('base64') });

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const signed = (index: unknown, privateKey = signer.privateKey) => {
    const payload = JSON.stringify(index);
    return JSON.stringify({ payload, signatures: [{ key: 'test', signature: sign('sha256', Buffer.from(payload), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64') }] });
};

const component = (key: string, extra = '') => `import { component2d, Graphics2D, Paint, Types } from "@motionscript/sdk/v1";
export default component2d({
    key: "${key}",
    state: { ...Paint.state, tint: Types.color("#ff0000"), level: Types.number(1, { min: 0, max: 1 }) },
    commands: { fillUp: () => ({ level: 1 }) },
    render: (ctx, state) => Paint.draw(ctx, state, new Graphics2D().rect(0, 0, ctx.width, ctx.height)),
});${extra}
`;

const files = new Map<string, string | Buffer>();
let requests: string[] = [];
let server: Server;
let home: string;
let dir: string;
let env: NodeJS.ProcessEnv;

function part(id: string, kind: string, payload: unknown, over: Partial<KitPart> = {}): KitPart {
    const [kit, key] = id.split('/');
    const text = JSON.stringify({ format: 1, id, kind, name: key, line: '', payload });
    const sha256 = sha(text);
    const version = sha256.slice(0, 16);
    files.set(`v1/items/${id}/${version}.json`, text);
    return { id, kit, key, kind, name: key, line: `A ${key}.`, aliases: [], goodFor: [], notFor: [], look: [], needs: [], version, sha256, engine: '1.0.0', ...over };
}

function publish(items: KitPart[]): void {
    const index: KitIndex = { format: 1, kits: [{ id: 'garden', name: 'Garden', line: 'Things outdoors.', notes: 'For gardens.', items: items.map((item) => item.id) }], items };
    files.set('v1/index.json', signed(index));
}

const gauge = (extra = '') => part('garden/rainGauge', 'component', { key: 'rainGauge', source: component('rainGauge', extra), files: { 'lib/marks.ts': 'export const marks = 10;\n' }, config: { node: { icon: 'cloud-rain' } } }, { name: 'Rain gauge', aliases: ['pluviometer'], commands: ['fillUp'] });
const sound = () => {
    const bytes = Buffer.from('RIFFrain');
    files.set(`v1/files/${sha(bytes).slice(0, 16)}/rain.wav`, bytes);
    return part('garden/rain', 'asset', { path: `v1/files/${sha(bytes).slice(0, 16)}/rain.wav`, sha256: sha(bytes), bytes: bytes.length, mimeType: 'audio/wav', fileName: 'rain.wav', credit: 'Motionscript', licence: 'CC0-1.0' }, { name: 'Rain' });
};

async function run(...argv: string[]): Promise<{ code: number; json: any; err: string }> {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main([...argv, '--cwd', dir, '--json'], { out: (text) => out.push(text), err: (text) => err.push(text) }, env);
    return { code, json: JSON.parse(out.join('')), err: err.join('\n') };
}

const age = () => {
    const file = path.join(home, 'kits', new URL(env.MOTIONSCRIPT_KITS_URL!).host.replace(':', '-'), 'v1/index.json');
    fs.utimesSync(file, new Date(0), new Date(0));
};

beforeEach(async () => {
    files.clear();
    requests = [];
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-kits-home-'));
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-kits-'));
    server = createServer((req, res) => {
        const rel = req.url!.slice('/kits/'.length);
        requests.push(rel);
        const body = files.get(rel);
        res.writeHead(body === undefined ? 404 : 200).end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    env = { ...process.env, MOTIONSCRIPT_HOME: home, MOTIONSCRIPT_KITS_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/kits` };
});

const stop = () => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
});

afterEach(async () => {
    await stop();
    for (const each of [home, dir]) fs.rmSync(each, { recursive: true, force: true });
});

describe('motionscript kits', () => {
    it('answers each thing asked for, and says what each is', async () => {
        publish([gauge(), sound(), part('garden/dusk', 'grade', {}, { name: 'Rainy dusk' })]);
        const { json } = await run('kits', 'pluviometer', 'rain', 'submarine');
        expect(json.results.map((each: { find: string; parts: Array<{ id: string }> }) => [each.find, each.parts.map((p) => p.id)])).toEqual([
            ['pluviometer', ['garden/rainGauge']],
            ['rain', ['garden/rain', 'garden/rainGauge', 'garden/dusk']],
            ['submarine', []],
        ]);
        expect(json.results[0].parts[0].kind).toBe('component');
    });

    it('describes a part and leaves the project alone', async () => {
        publish([gauge()]);
        const { json } = await run('kits', 'garden/rainGauge');
        expect(json).toMatchObject({ key: 'rainGauge', base: 'node2d', add: 'motionscript add garden/rainGauge' });
        expect(Object.keys(json.properties)).toContain('level');
        expect(json.origin).toBeUndefined();
        expect(fs.readdirSync(dir)).toEqual([]);
    });

    it('copies a component and a file, once, with the record of where they are from', async () => {
        const item = gauge();
        publish([item, sound()]);
        const { json } = await run('add', 'garden/rainGauge', 'kit:garden/rain');
        expect(json.added).toEqual([
            { id: 'garden/rainGauge', name: 'Rain gauge', kind: 'component', type: 'rainGauge', path: 'components/garden/rain-gauge' },
            { id: 'garden/rain', name: 'Rain', kind: 'asset', path: 'public/kits/garden/rain.wav', src: 'kits/garden/rain.wav', credit: 'Motionscript' },
        ]);
        const folder = path.join(dir, 'components/garden/rain-gauge');
        expect(fs.existsSync(path.join(folder, 'lib/marks.ts'))).toBe(true);
        const config = JSON.parse(fs.readFileSync(path.join(folder, 'node.json'), 'utf8'));
        expect(config).toEqual({ node: { icon: 'cloud-rain' }, kit: `garden/rainGauge@${item.version}` });
        expect(readKitRecord(config)).toEqual({ id: 'garden/rainGauge', version: item.version });

        const type = await run('nodes', 'rainGauge');
        expect(type.json.origin).toBe('components/garden/rain-gauge');

        fs.appendFileSync(path.join(folder, 'node.tsx'), '// mine\n');
        const again = await run('add', 'garden/rainGauge', 'garden/rain');
        expect(again.json.added.map((each: { alreadyHere?: boolean }) => each.alreadyHere)).toEqual([true, true]);
        expect(fs.readFileSync(path.join(folder, 'node.tsx'), 'utf8')).toContain('// mine');
    });

    it('shows what a newer version changes, and takes it with --yes, but for what was edited here', async () => {
        publish([gauge()]);
        await run('add', 'garden/rainGauge');
        expect((await run('update')).json.updates).toEqual([{ kit: 'garden', from: 'motionscript', upToDate: true, files: [] }]);
        const newer = gauge('\n// v2');
        publish([newer]);
        age();
        const folder = path.join(dir, 'components/garden/rain-gauge');
        const at = (file: string) => fs.readFileSync(path.join(folder, file), 'utf8');
        expect((await run('add', 'garden/rainGauge')).json.added[0]).toMatchObject({ alreadyHere: true, older: true });
        const shown = (await run('update', 'garden')).json;
        expect(shown.next).toBe('motionscript update --yes');
        expect(shown.updates[0].files[0]).toMatchObject({ file: 'components/garden/rain-gauge/node.tsx', state: 'changed', done: false, diff: expect.stringContaining('+// v2') });
        expect(at('node.tsx')).not.toContain('// v2');

        const before = at('node.tsx');
        fs.writeFileSync(path.join(folder, 'node.tsx'), before.replace(/\n/g, '\r\n') + '// mine\r\n');
        fs.writeFileSync(path.join(folder, 'lib/marks.ts'), 'export const marks = 12;\n');
        const taken = (await run('update', '--yes')).json;
        // The marks are edited here and as they were in the kit, so they are nobody's news.
        expect(taken.updates[0].files.map((each: { file: string; state: string; done: boolean }) => [path.basename(each.file), each.state, each.done])).toEqual([['node.tsx', 'edited', false], ['node.json', 'changed', true]]);
        expect(at('node.tsx')).toContain('// mine');
        expect(at('node.json')).toContain(newer.version);
        await run('update', '--yes', '--force');
        expect(at('node.tsx')).toContain('// v2');
        expect(at('lib/marks.ts')).toContain('12');
    });

    it('never writes over a component that is not its copy, and writes nothing at all then', async () => {
        publish([gauge(), sound()]);
        const own = path.join(dir, 'components/my-gauge');
        fs.mkdirSync(own, { recursive: true });
        fs.writeFileSync(path.join(own, 'node.tsx'), component('rainGauge'));
        const { code, json } = await run('add', 'garden/rain', 'garden/rainGauge');
        expect([code, json.error.code]).toEqual([1, 'ALREADY_EXISTS']);
        expect(fs.existsSync(path.join(dir, 'public'))).toBe(false);
        expect(fs.readdirSync(path.join(dir, 'components'))).toEqual(['my-gauge']);
    });

    it('refuses what only the app can use and what this engine cannot draw', async () => {
        publish([part('garden/dusk', 'grade', {}), { ...gauge(), engine: '99.0.0' }]);
        expect((await run('add', 'garden/dusk')).json.error.code).toBe('NOT_SUPPORTED');
        expect((await run('add', 'garden/rainGauge')).json.error.code).toBe('KITS_NEED_UPDATE');
        expect((await run('kits', 'rain')).json.results[0].parts).toEqual([]);
    });

    it('adds a whole kit without what only the app can use, and says so', async () => {
        publish([part('garden/dusk', 'grade', {}), sound()]);
        const { json, code } = await run('add', 'garden');
        expect(code).toBe(0);
        expect(json.added.map((each: { id: string }) => each.id)).toEqual(['garden/rain']);
        expect(json.left).toEqual([{ id: 'garden/dusk', name: 'dusk', kind: 'grade' }]);
    });

    it('works with no network once a part was fetched', async () => {
        publish([gauge()]);
        await run('kits', 'garden/rainGauge');
        age();
        await stop();
        const { code, err } = await run('add', 'garden/rainGauge');
        expect(code).toBe(0);
        expect(err).toContain('as last fetched');
    });

    it('asks for the index once in a while, not on every command', async () => {
        publish([gauge()]);
        await run('kits', 'rain');
        await run('kits', 'gauge');
        expect(requests).toEqual(['v1/index.json']);
    });

    it('uses nothing that is not as it was signed', async () => {
        const item = gauge();
        publish([item]);
        const itemPath = `v1/items/${item.id}/${item.version}.json`;
        const whole = files.get(itemPath)!;
        files.set(itemPath, String(whole).replace('10', '11'));
        expect((await run('add', item.id)).json.error.code).toBe('KITS_NOT_TRUSTED');
        expect(fs.existsSync(path.join(dir, 'components'))).toBe(false);

        // A cached copy somebody changed is fetched again.
        files.set(itemPath, whole);
        await run('kits', item.id);
        const cached = path.join(home, 'kits', new URL(env.MOTIONSCRIPT_KITS_URL!).host.replace(':', '-'), itemPath);
        fs.writeFileSync(cached, String(whole).replace('10', '11'));
        await run('add', item.id);
        expect(fs.readFileSync(path.join(dir, 'components/garden/rain-gauge/lib/marks.ts'), 'utf8')).toContain('10');
    });

    it('takes an index only from a key it knows', () => {
        const index = { format: 1, kits: [], items: [] };
        expect(readKitIndex(signed(index), pair.keys)).toEqual(index);
        const stranger = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
        expect(() => readKitIndex(signed(index, stranger), pair.keys)).toThrow(/not signed/);
        expect(() => readKitIndex(signed(index), [])).toThrow(/not signed/);
        expect(() => readKitIndex(signed(index).replace('kits', 'kitz'), pair.keys)).toThrow(/not signed/);
    });

    it('does not count the development key for a hosted address', async () => {
        publish([gauge()]);
        const text = files.get('v1/index.json') as string;
        const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(text));
        env.MOTIONSCRIPT_KITS_URL = 'https://files.example.com/kits';
        expect((await run('kits', 'rain')).json.error.code).toBe('KITS_NOT_TRUSTED');
        fetched.mockRestore();
    });

    it('leaves the design rules to components written here', async () => {
        publish([gauge()]);
        await run('init', '--no-install');
        await run('add', 'garden/rainGauge');
        const about = async () => (await run('check')).json.issues.filter((issue: { path: string }) => issue.path.startsWith('components/garden/rain-gauge/')).map((issue: { message: string }) => issue.message);
        expect(await about()).toEqual([]);
        fs.rmSync(path.join(dir, 'components/garden/rain-gauge/node.json'));
        expect((await about()).join()).toContain('"tint" is a colour prop');
    });
});

describe('kit search', () => {
    it('ranks a name over what a part is good for', () => {
        const parts = [gauge(), { ...sound(), goodFor: ['a rain gauge'] }];
        expect(searchParts(parts, 'rain gauges')[0].id).toBe('garden/rainGauge');
        expect(searchParts(parts, 'the')).toEqual([]);
    });

    it('counts a prerelease as its release', () => {
        expect([engineDraws('2.0.0', '2.0.0-test.1'), engineDraws('2.0.1', '2.0.0'), engineDraws('1.9.0', '2.0.0')]).toEqual([true, false, true]);
    });
});

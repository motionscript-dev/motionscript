import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { listEditors, postOpen, readEditorFiles, type EditorFile } from '../editors.js';
import { runMcpProxy } from '../mcp-proxy.js';

/** A stand-in editor: its status and open endpoints, and a Streamable HTTP MCP server with one tool. */
async function fakeEditor(token: string) {
    const calls: Array<{ path: string; body: unknown }> = [];
    let sessions = 0;
    const server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c));
        req.on('end', () => {
            const body = raw ? JSON.parse(raw) as Record<string, unknown> : null;
            calls.push({ path: req.url ?? '', body });
            if (req.headers.authorization !== `Bearer ${token}`) {
                res.writeHead(401).end('{"error":"bad token"}');
                return;
            }
            const json = (status: number, value: unknown, headers: Record<string, string> = {}) => {
                res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(value));
            };
            if (req.url === '/status') return json(200, { ready: true, workspace: 'w1', project: null, features: ['components', 7] });
            if (req.url === '/open') return json(200, { projectId: 'p1', name: 'Imported' });
            const message = body as { id?: string; method?: string; params?: Record<string, unknown> };
            if (message.method === 'initialize') {
                sessions++;
                return json(200, { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake' } } }, { 'mcp-session-id': `s${sessions}` });
            }
            if (message.method === 'notifications/initialized') return res.writeHead(202).end();
            if (message.method === 'tools/list') return json(200, { jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'project_get', inputSchema: { type: 'object' } }] } });
            if (message.method === 'tools/call') {
                const sse = `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: `called ${String(message.params?.name)}` }] } })}\n\n`;
                return res.writeHead(200, { 'content-type': 'text/event-stream' }).end(sse);
            }
            json(404, { error: 'unknown' });
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { base, calls, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

function editorFile(base: string, token: string, pid = process.pid): EditorFile {
    return {
        protocol: 1,
        id: 'test.editor',
        name: 'Test Editor',
        version: '9.9.9',
        launch: { command: '/bin/true' },
        running: { pid, token, status: `${base}/status`, open: `${base}/open`, mcp: { scene: `${base}/mcp/scene` } },
    };
}

const dirs: string[] = [];
const servers: Array<() => Promise<void>> = [];
afterEach(async () => {
    for (const close of servers.splice(0)) await close();
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function editorsDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-editors-'));
    dirs.push(dir);
    return dir;
}

describe('the editor connection', () => {
    it('lists editors without their tokens, and marks one whose process is gone as stale', async () => {
        const dir = editorsDir();
        const editor = await fakeEditor('t0k3n');
        servers.push(editor.close);
        fs.writeFileSync(path.join(dir, 'live.json'), JSON.stringify(editorFile(editor.base, 't0k3n')));
        fs.writeFileSync(path.join(dir, 'dead.json'), JSON.stringify({ ...editorFile(editor.base, 'x', 2 ** 22 + 12345), id: 'dead' }));
        fs.writeFileSync(path.join(dir, 'junk.json'), '{ not json');
        const list = await listEditors({ dir });
        expect(list.map((e) => [e.id, e.running, e.stale])).toEqual([['dead', false, true], ['test.editor', true, false]]);
        expect(list[1].status).toEqual({ ready: true, workspace: { id: 'w1' }, project: null, features: ['components'] });
        expect(JSON.stringify(list)).not.toContain('t0k3n');
    });

    it('hands a document over with the run token', async () => {
        const editor = await fakeEditor('abc');
        servers.push(editor.close);
        expect(await postOpen(editorFile(editor.base, 'abc'), '/tmp/video.json')).toEqual({ projectId: 'p1', name: 'Imported' });
        expect(editor.calls.at(-1)).toEqual({ path: '/open', body: { path: '/tmp/video.json' } });
        await postOpen(editorFile(editor.base, 'abc'), '/tmp/video.json', { new: true });
        expect(editor.calls.at(-1)).toEqual({ path: '/open', body: { path: '/tmp/video.json', new: true } });
        await expect(postOpen(editorFile(editor.base, 'wrong'), '/tmp/video.json')).rejects.toThrow(/could not open/);
    });
});

describe('the MCP proxy', () => {
    it('lists nothing with no editor, then announces and forwards to one that starts', async () => {
        const dir = editorsDir();
        const editor = await fakeEditor('tok');
        servers.push(editor.close);
        const input = new PassThrough();
        const output = new PassThrough();
        const received: Array<Record<string, unknown>> = [];
        let buffer = '';
        output.on('data', (chunk: Buffer) => {
            buffer += chunk.toString();
            let at: number;
            while ((at = buffer.indexOf('\n')) >= 0) {
                received.push(JSON.parse(buffer.slice(0, at)) as Record<string, unknown>);
                buffer = buffer.slice(at + 1);
            }
        });
        const until = async (test: (m: Record<string, unknown>) => boolean) => {
            for (let i = 0; i < 100; i++) {
                const found = received.find(test);
                if (found) return found;
                await new Promise((r) => setTimeout(r, 20));
            }
            throw new Error(`timed out; got ${JSON.stringify(received)}`);
        };
        const done = runMcpProxy({ surface: 'scene', input, output, dir, pollMs: 50, version: '0.0.0' });
        const ask = (message: Record<string, unknown>) => input.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

        ask({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't' } } });
        expect(await until((m) => m.id === 1)).toMatchObject({ result: { capabilities: { tools: { listChanged: true } } } });
        ask({ method: 'notifications/initialized' });
        ask({ id: 2, method: 'tools/list' });
        expect(await until((m) => m.id === 2)).toMatchObject({ result: { tools: [] } });

        fs.writeFileSync(path.join(dir, 'e.json'), JSON.stringify(editorFile(editor.base, 'tok')));
        await until((m) => m.method === 'notifications/tools/list_changed');
        ask({ id: 3, method: 'tools/list' });
        expect(await until((m) => m.id === 3)).toMatchObject({ result: { tools: [{ name: 'project_get' }] } });
        ask({ id: 4, method: 'tools/call', params: { name: 'project_get', arguments: {} } });
        expect(await until((m) => m.id === 4)).toMatchObject({ result: { content: [{ text: 'called project_get' }] } });

        fs.rmSync(path.join(dir, 'e.json'));
        await until((m) => m.method === 'notifications/tools/list_changed' && received.filter((r) => r.method === 'notifications/tools/list_changed').length === 2);
        ask({ id: 5, method: 'tools/call', params: { name: 'project_get', arguments: {} } });
        expect(await until((m) => m.id === 5)).toMatchObject({ result: { isError: true } });

        input.end();
        await done;
        expect(readEditorFiles(dir)).toEqual([]);
    });
});

import readline from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { isAlive, readEditorFiles } from './editors.js';

// A stdio MCP server standing in for a running editor's HTTP one, so an agent registers one command once and never
// handles a token or a port. With no editor running it lists no tools; when one starts or quits it tells the client
// (`notifications/tools/list_changed`) and forwards to the new one.

const LATEST_PROTOCOL = '2025-06-18';

type Json = Record<string, unknown>;

interface Message {
    jsonrpc: '2.0';
    id?: string | number | null;
    method?: string;
    params?: Json;
    result?: unknown;
    error?: { code: number; message: string; data?: unknown };
}

interface Target {
    key: string;
    name: string;
    url: string;
    token: string;
}

export interface ProxyOptions {
    surface: string;
    input: Readable;
    output: Writable;
    /** Editors directory; defaults to `<MOTIONSCRIPT_HOME>/editors`. */
    dir?: string;
    pollMs?: number;
    version: string;
    log?: (text: string) => void;
}

export function runMcpProxy(options: ProxyOptions): Promise<void> {
    const { surface, output, version } = options;
    const log = options.log ?? (() => undefined);
    const send = (message: Message) => output.write(`${JSON.stringify(message)}\n`);

    let clientProtocol = LATEST_PROTOCOL;
    let clientReady = false;
    let target = findTarget(surface, options.dir);
    let upstream: { session: string | null; protocol: string | null } | null = null;
    let starting: Promise<void> | null = null;
    let nextId = 1;

    const watch = setInterval(() => {
        const next = findTarget(surface, options.dir);
        if (next?.key === target?.key) return;
        log(next ? `forwarding to ${next.name}` : 'no editor running');
        target = next;
        upstream = null;
        starting = null;
        if (clientReady) send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
    }, options.pollMs ?? 2000);
    watch.unref();

    async function post(to: Target, message: Message): Promise<Message[]> {
        const headers: Record<string, string> = {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: `Bearer ${to.token}`,
        };
        if (upstream?.session) headers['mcp-session-id'] = upstream.session;
        if (upstream?.protocol) headers['mcp-protocol-version'] = upstream.protocol;
        const res = await fetch(to.url, { method: 'POST', headers, body: JSON.stringify(message) });
        const session = res.headers.get('mcp-session-id');
        if (session && upstream) upstream.session = session;
        if (res.status === 202 || res.status === 204) return [];
        const body = await res.text();
        if (!res.ok) throw Object.assign(new Error(`${to.name} answered HTTP ${res.status}: ${body.slice(0, 200)}`), { status: res.status });
        const type = res.headers.get('content-type') ?? '';
        if (type.includes('text/event-stream')) {
            return body.split(/\r?\n\r?\n/).map((block) => block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n'))
                .filter(Boolean).map((data) => JSON.parse(data) as Message);
        }
        if (!body.trim()) return [];
        const parsed = JSON.parse(body) as Message | Message[];
        return Array.isArray(parsed) ? parsed : [parsed];
    }

    async function ensureUpstream(to: Target): Promise<void> {
        if (upstream && !starting) return;
        starting ??= (async () => {
            upstream = { session: null, protocol: null };
            const replies = await post(to, {
                jsonrpc: '2.0',
                id: `init-${nextId++}`,
                method: 'initialize',
                params: { protocolVersion: clientProtocol, capabilities: {}, clientInfo: { name: 'motionscript-cli', version } },
            });
            const result = replies.find((r) => r.result)?.result as { protocolVersion?: string } | undefined;
            if (!result) throw new Error(`${to.name} did not answer initialize.`);
            upstream.protocol = result.protocolVersion ?? clientProtocol;
            await post(to, { jsonrpc: '2.0', method: 'notifications/initialized' });
        })();
        try {
            await starting;
        } catch (err) {
            upstream = null;
            throw err;
        } finally {
            starting = null;
        }
    }

    /** One request forwarded, retried once on a fresh session when the editor forgot ours (restarted, or 404). */
    async function forward(method: string, params: Json | undefined): Promise<Message> {
        for (let attempt = 0; ; attempt++) {
            const to = target;
            if (!to) throw new Error('No editor is running.');
            try {
                await ensureUpstream(to);
                const id = `fwd-${nextId++}`;
                const replies = await post(to, { jsonrpc: '2.0', id, method, ...(params && { params }) });
                const reply = replies.find((r) => r.id === id);
                if (!reply) throw new Error(`${to.name} sent no reply to ${method}.`);
                return reply;
            } catch (err) {
                const status = (err as { status?: number }).status;
                if (attempt === 0 && (status === 404 || status === 401 || status === 400)) {
                    upstream = null;
                    target = findTarget(surface, options.dir);
                    continue;
                }
                throw err;
            }
        }
    }

    async function handle(message: Message): Promise<void> {
        const { id, method } = message;
        const answer = (result: unknown) => { if (id !== undefined) send({ jsonrpc: '2.0', id, result }); };
        const fail = (code: number, text: string) => { if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code, message: text } }); };
        switch (method) {
            case 'initialize': {
                const asked = message.params?.protocolVersion;
                if (typeof asked === 'string') clientProtocol = asked;
                answer({
                    protocolVersion: clientProtocol,
                    capabilities: { tools: { listChanged: true } },
                    serverInfo: { name: `motionscript-editor-${surface}`, version },
                    instructions: `Forwards to the "${surface}" tools of the running editor. With no editor running there are no tools; \`motionscript editors\` lists editors and \`motionscript open\` hands one a document.`,
                });
                return;
            }
            case 'notifications/initialized':
                clientReady = true;
                return;
            case 'ping':
                answer({});
                return;
            case 'tools/list': {
                if (!target) return answer({ tools: [] });
                try {
                    const reply = await forward('tools/list', message.params);
                    return reply.error ? answer({ tools: [] }) : answer(reply.result);
                } catch (err) {
                    log(`tools/list: ${(err as Error).message}`);
                    return answer({ tools: [] });
                }
            }
            case 'tools/call': {
                if (!target) {
                    return answer({ isError: true, content: [{ type: 'text', text: 'No editor is running, so its tools are gone. Start it (`motionscript editors` lists the installed ones) or work on files with the motionscript CLI.' }] });
                }
                try {
                    const reply = await forward('tools/call', message.params);
                    if (reply.error) return fail(reply.error.code, reply.error.message);
                    return answer(reply.result);
                } catch (err) {
                    return answer({ isError: true, content: [{ type: 'text', text: (err as Error).message }] });
                }
            }
            case 'resources/list':
                return answer({ resources: [] });
            case 'prompts/list':
                return answer({ prompts: [] });
            default:
                if (method?.startsWith('notifications/')) return;
                return fail(-32601, `Method not found: ${method}`);
        }
    }

    return new Promise((resolve) => {
        let chain = Promise.resolve();
        const lines = readline.createInterface({ input: options.input });
        lines.on('line', (line) => {
            if (!line.trim()) return;
            let message: Message;
            try {
                message = JSON.parse(line) as Message;
            } catch {
                send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
                return;
            }
            // Calls run in order, as the client sent them: an editor's tools edit one document.
            chain = chain.then(() => handle(message)).catch((err: unknown) => log(`handler: ${(err as Error).message}`));
        });
        lines.on('close', () => {
            clearInterval(watch);
            void chain.then(() => resolve());
        });
    });
}

/** The first running editor that serves `surface`. */
function findTarget(surface: string, dir?: string): Target | null {
    for (const { editor } of readEditorFiles(dir)) {
        const running = editor.running;
        const url = running?.mcp?.[surface];
        if (running && url && isAlive(running.pid)) {
            return { key: `${editor.id}|${running.pid}|${url}`, name: editor.name, url, token: running.token };
        }
    }
    return null;
}

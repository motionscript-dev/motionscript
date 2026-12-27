/**
 * A headless copy of the Chrome (or Edge, or Chromium) already on the machine, spoken to over its debugging protocol.
 * Nothing is downloaded and no browser library is needed.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, extname, join, resolve, sep } from 'node:path';
import type { CdpSession } from './types.js';

const CANDIDATES: Partial<Record<NodeJS.Platform, string[]>> = {
    darwin: [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ],
    win32: ['PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA'].flatMap((key) =>
        process.env[key] ? [join(process.env[key]!, 'Google/Chrome/Application/chrome.exe'), join(process.env[key]!, 'Microsoft/Edge/Application/msedge.exe')] : [],
    ),
    linux: (process.env.PATH ?? '').split(delimiter).flatMap((dir) => ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'].map((name) => join(dir, name))),
};

export function findChrome(): string {
    const found = [process.env.MOTIONSCRIPT_CHROME, ...(CANDIDATES[process.platform] ?? [])].find((path) => path && existsSync(path));
    if (!found) throw new Error('No Chrome, Edge or Chromium found. Install one, or point MOTIONSCRIPT_CHROME at its executable.');
    return found;
}

export interface Chrome {
    cdp: CdpSession;
    /** Navigates and waits for the load event. Throws when the page cannot be reached or draws nothing. */
    load(url: string): Promise<void>;
    /** Errors the page's own scripts threw. */
    errors: string[];
    close(): Promise<void>;
}

export async function launchChrome(executable = findChrome()): Promise<Chrome> {
    const profile = await mkdtemp(join(tmpdir(), 'ms-ui-'));
    const child: ChildProcess = spawn(
        executable,
        ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars', '--force-color-profile=srgb', 'about:blank'],
        { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    const exited = new Promise<void>((done) => child.once('exit', () => done()));
    const stop = async () => {
        child.kill();
        await Promise.race([exited, new Promise((done) => setTimeout(done, 3000))]);
        if (child.exitCode === null) child.kill('SIGKILL');
        await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    };
    try {
        const port = await new Promise<string>((done, fail) => {
            let log = '';
            const timer = setTimeout(() => fail(new Error(`Chrome did not start: ${log.slice(-400)}`)), 20_000);
            child.stderr!.on('data', (chunk) => {
                log += chunk;
                const match = log.match(/DevTools listening on ws:\/\/[^:]+:(\d+)/);
                if (match) {
                    clearTimeout(timer);
                    done(match[1]);
                }
            });
            child.once('error', fail);
            child.once('exit', () => fail(new Error(`Chrome exited while starting: ${log.slice(-400)}`)));
        });
        const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
        const page = targets.find((t) => t.type === 'page');
        if (!page) throw new Error('Chrome opened no page.');
        const socket = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((done, fail) => {
            socket.onopen = done;
            socket.onerror = () => fail(new Error('Could not connect to Chrome.'));
        });

        let next = 0;
        const pending = new Map<number, { done: (value: unknown) => void; fail: (error: Error) => void }>();
        const listeners = new Map<string, Array<() => void>>();
        const errors: string[] = [];
        socket.onmessage = (message) => {
            const data = JSON.parse(String(message.data));
            if (data.id !== undefined) {
                const waiting = pending.get(data.id);
                pending.delete(data.id);
                if (data.error) waiting?.fail(new Error(data.error.message));
                else waiting?.done(data.result);
                return;
            }
            if (data.method === 'Runtime.exceptionThrown') {
                const detail = data.params.exceptionDetails;
                errors.push(String(detail.exception?.description ?? detail.text).split('\n')[0]);
            }
            for (const listener of listeners.get(data.method)?.splice(0) ?? []) listener();
        };
        socket.onclose = () => {
            for (const waiting of pending.values()) waiting.fail(new Error('Chrome closed.'));
            pending.clear();
        };
        const cdp: CdpSession = {
            send: (method, params = {}) =>
                new Promise((done, fail) => {
                    const id = ++next;
                    pending.set(id, { done, fail });
                    socket.send(JSON.stringify({ id, method, params }));
                }),
        };
        const once = (method: string, ms: number) =>
            new Promise<void>((done) => {
                listeners.set(method, [...(listeners.get(method) ?? []), done]);
                setTimeout(done, ms);
            });

        return {
            cdp,
            errors,
            async load(url) {
                await cdp.send('Page.enable');
                await cdp.send('Runtime.enable');
                const loaded = once('Page.loadEventFired', 30_000);
                const { errorText } = await cdp.send('Page.navigate', { url });
                if (errorText) throw new Error(`Could not open ${url}: ${errorText}`);
                await loaded;
                const drawn = `new Promise((done) => {
                    const until = Date.now() + 8000;
                    const look = () => ([...document.body.querySelectorAll('*')].some((e) => e.tagName !== 'SCRIPT' && e.getBoundingClientRect().height > 1) ? done(true) : Date.now() > until ? done(false) : setTimeout(look, 100));
                    look();
                })`;
                const reply = await cdp.send('Runtime.evaluate', { expression: drawn, awaitPromise: true, returnByValue: true });
                if (!reply.result.value) throw new Error(`The page drew nothing.${errors.length ? ` It threw: ${errors[0]}` : ''}`);
            },
            async close() {
                socket.close();
                await stop();
            },
        };
    } catch (error) {
        await stop();
        throw error;
    }
}

const TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
    '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.webm': 'video/webm',
};

export interface Server {
    origin: string;
    close(): Promise<void>;
}

/** Serves `pages` (path to HTML) and then the files under `roots`, to this machine only. */
export async function serve(roots: string[], pages: Record<string, string> = {}): Promise<Server> {
    const folders = await Promise.all(roots.filter((r) => existsSync(r)).map((r) => realpath(resolve(r))));
    const server = createServer(async (request, response) => {
        const path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
        const send = (type: string, body: string | Buffer) => response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(body);
        if (Object.hasOwn(pages, path)) return void send(TYPES['.html'], pages[path]);
        for (const root of folders) {
            try {
                const file = await realpath(join(root, path));
                // A path or link that leaves the folder is not served.
                if (file.startsWith(root + sep) && (await stat(file)).isFile()) return void send(TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', await readFile(file));
            } catch { /* not in this folder */ }
        }
        response.writeHead(404).end();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as { port: number };
    return {
        origin: `http://127.0.0.1:${port}`,
        close: () =>
            new Promise<void>((done) => {
                server.closeAllConnections();
                server.close(() => done());
            }),
    };
}

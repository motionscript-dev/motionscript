// Server render benchmark: each engine × scenario in a fresh process, timed by the worker and with its process tree's
// peak resident memory sampled from outside (a native draw can
// hold the worker's event loop, so the worker cannot sample itself).
//
//     tsx scripts/bench-server.ts <label>=<path to engine dist/index.js> [...] [--runs 3] [--out out/bench]
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'bench', 'worker.mjs');
const SCENARIOS = ['still', 'video', 'video-audio'] as const;

interface Run {
    scenario: string;
    importMs: number;
    startMs: number;
    firstFrameMs?: number;
    renderMs: number;
    totalMs: number;
    fps?: number;
    bytes: number;
    errors: string[];
    peakTreeMb: number;
}

function treeRssKb(root: number): number {
    const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss='], { encoding: 'utf8' })
        .trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number));
    const children = new Map<number, number[]>();
    const rss = new Map<number, number>();
    for (const [pid, ppid, kb] of rows) {
        rss.set(pid, kb);
        children.set(ppid, [...(children.get(ppid) ?? []), pid]);
    }
    let total = 0;
    const stack = [root];
    while (stack.length > 0) {
        const pid = stack.pop()!;
        total += rss.get(pid) ?? 0;
        stack.push(...(children.get(pid) ?? []));
    }
    return total;
}

function runOnce(engine: string, scenario: string): Promise<Run> {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), `ms-bench-${scenario}-`));
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [WORKER, engine, scenario, workdir], { stdio: ['ignore', 'pipe', 'inherit'] });
        let out = '';
        let peak = 0;
        // Every 250 ms: sampling faster costs enough CPU to slow the render it measures.
        const timer = setInterval(() => { peak = Math.max(peak, treeRssKb(child.pid!)); }, 250);
        child.stdout.on('data', (chunk) => { out += chunk; });
        child.on('exit', (code) => {
            clearInterval(timer);
            fs.rmSync(workdir, { recursive: true, force: true });
            const line = out.split('\n').find((l) => l.startsWith('BENCH '));
            if (code !== 0 || !line) return reject(new Error(`${scenario} exited ${code}:\n${out}`));
            resolve({ ...JSON.parse(line.slice(6)), peakTreeMb: Math.round(peak / 1024) });
        });
    });
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

async function main() {
    const args = process.argv.slice(2);
    const runs = Number(args[args.indexOf('--runs') + 1] || 3) || 3;
    const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : 'out/bench';
    const engines = args.filter((a) => a.includes('=') && !a.startsWith('--')).map((a) => a.split('=') as [string, string]);
    const report: Record<string, Record<string, Run>> = {};
    for (const [label, engine] of engines) {
        report[label] = {};
        for (const scenario of SCENARIOS) {
            const all: Run[] = [];
            for (let i = 0; i < runs; i++) all.push(await runOnce(path.resolve(engine), scenario));
            const pick = (key: keyof Run) => median(all.map((r) => r[key] as number));
            report[label][scenario] = {
                ...all[0],
                importMs: pick('importMs'), startMs: pick('startMs'), renderMs: pick('renderMs'),
                totalMs: pick('totalMs'), peakTreeMb: pick('peakTreeMb'),
                ...(all[0].fps ? { fps: pick('fps') } : {}),
                ...(all[0].firstFrameMs ? { firstFrameMs: pick('firstFrameMs') } : {}),
            };
            console.log(label, scenario, JSON.stringify(report[label][scenario]));
        }
    }
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'bench.json'), JSON.stringify({ platform: `${process.platform}-${process.arch}`, cpu: os.cpus()[0]?.model, runs, report }, null, 2));
}

await main();

// Compares `smoke.mjs` outputs from other runtimes with Node's, through ffmpeg's PSNR filter, and checks each video
// kept its audio track: `node scripts/compare.mjs <node out> <other out>...`. The same addon draws on the same adapter,
// so anything short of a near-identical frame means a runtime changed what was rendered or encoded.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const MIN_PSNR = 45;
const [reference, ...others] = process.argv.slice(2);
if (!reference || others.length === 0) throw new Error('usage: compare.mjs <node out> <other out>...');

function psnr(a, b) {
    const result = spawnSync('ffmpeg', ['-hide_banner', '-i', a, '-i', b, '-lavfi', 'psnr', '-f', 'null', '-'], { encoding: 'utf8' });
    const match = /PSNR .*average:(inf|[\d.]+)/.exec(result.stderr);
    if (!match) throw new Error(`ffmpeg could not compare ${a} and ${b}:\n${result.stderr.slice(-800)}`);
    return match[1] === 'inf' ? Infinity : Number(match[1]);
}

function streams(file) {
    const result = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', file], { encoding: 'utf8' });
    return result.stdout.trim().split('\n');
}

let failed = false;
for (const dir of others) {
    for (const file of ['still.png', 'video.mp4']) {
        const db = psnr(path.join(reference, file), path.join(dir, file));
        const ok = db >= MIN_PSNR;
        failed ||= !ok;
        console.log(`${ok ? 'ok  ' : 'FAIL'} ${dir}/${file}: ${db} dB against ${reference}`);
    }
    const kinds = streams(path.join(dir, 'video.mp4'));
    const ok = kinds.includes('video') && kinds.includes('audio');
    failed ||= !ok;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${dir}/video.mp4 streams: ${kinds.join(', ')}`);
}
process.exit(failed ? 1 : 0);

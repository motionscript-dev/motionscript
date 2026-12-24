// Draws the pictures stored with the built-in themes (`packages/sdk/themes/<id>/pictures/`): each theme's sheet and
// the last frame of each plate. Run it after changing a theme, with the packages built: `pnpm theme-pictures [id…]`.
// It needs a GPU, ffmpeg, and the themes' fonts (fetched once into the font cache).
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sdk = path.join(cli, '../sdk');
const ids = process.argv.length > 2 ? process.argv.slice(2) : JSON.parse(fs.readFileSync(path.join(sdk, 'themes/index.json'), 'utf8'));
execFileSync(process.execPath, [path.join(sdk, 'scripts/build-themes.mjs')], { stdio: 'inherit' });

async function draw(id) {
    const built = path.join(sdk, 'dist/themes', id);
    const pictures = path.join(sdk, 'themes', id, 'pictures');
    const code = await new Promise((resolve) => {
        spawn(process.execPath, [path.join(cli, 'dist/bin.js'), 'themes', 'sheet', path.join(sdk, 'dist/themes', `${id}.theme.json`)], { stdio: ['ignore', 'inherit', 'inherit'] }).on('close', resolve);
    });
    if (code !== 0) throw new Error(`${id} could not be drawn.`);
    fs.rmSync(pictures, { recursive: true, force: true });
    fs.mkdirSync(pictures, { recursive: true });
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', path.join(built, 'sheet.png'), '-q:v', '4', path.join(pictures, 'sheet.jpg')]);
    fs.rmSync(path.join(built, 'sheet.png'));
    for (const file of fs.readdirSync(built).filter((f) => f.endsWith('.jpg') && f !== 'sheet.jpg')) fs.copyFileSync(path.join(built, file), path.join(pictures, file));
    fs.copyFileSync(path.join(pictures, 'sheet.jpg'), path.join(built, 'sheet.jpg'));
}

// The first alone, so the fonts two themes share are fetched once; then three at a time.
const queue = [...ids];
await draw(queue.shift());
await Promise.all([1, 2, 3].map(async () => {
    while (queue.length) await draw(queue.shift());
}));

// The default themes, from `themes/<id>/` (theme.json, guide.md, finishes/*.wgsl, plates.mjs) into one JSON file a
// theme and one a plate: `dist/themes/<id>.theme.json` and `dist/themes/<id>/<plate>.json`. `--out <dir>` writes
// elsewhere. Run after the build: it checks each theme with the built `checkTheme`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const flag = process.argv.indexOf('--out');
const out = flag < 0 ? path.join(root, 'dist/themes') : path.resolve(process.argv[flag + 1]);
const { checkTheme } = await import(pathToFileURL(path.join(root, 'dist/theme.js')).href);

/** The rows of a plate's tree: each node its parent's id and its place in it. */
const rows = (nodes, parentId = null) => nodes.flatMap(({ children = [], ...node }, i) => [{ ...node, parentId, layerOrder: i }, ...rows(children, node.id || null)]);

fs.rmSync(out, { recursive: true, force: true });
const ids = JSON.parse(fs.readFileSync(path.join(root, 'themes/index.json'), 'utf8'));
for (const id of ids) {
    const dir = path.join(root, 'themes', id);
    const theme = JSON.parse(fs.readFileSync(path.join(dir, 'theme.json'), 'utf8'));
    theme.guide = fs.readFileSync(path.join(dir, 'guide.md'), 'utf8').trim();
    for (const finish of theme.finishes) {
        finish.source = fs.readFileSync(path.join(dir, 'finishes', `${finish.id}.wgsl`), 'utf8').trim();
    }
    const errors = checkTheme(theme).filter((issue) => issue.severity === 'error');
    if (errors.length) throw new Error(`${id}:\n${errors.map((e) => `  ${e.path}: ${e.message}`).join('\n')}`);
    fs.mkdirSync(path.join(out, id), { recursive: true });
    fs.writeFileSync(path.join(out, `${id}.theme.json`), JSON.stringify(theme));
    const plates = await import(pathToFileURL(path.join(dir, 'plates.mjs')).href);
    for (const plate of theme.plates) {
        const { tracks, ...document } = plates[plate.id];
        fs.writeFileSync(path.join(out, id, `${plate.id}.json`), JSON.stringify({
            ...document,
            name: `${theme.name}: ${plate.name}`,
            themeSource: { id, revision: theme.revision },
            tracks: tracks.map((track) => ({ ...track, clip: { ...track.clip, nodes: rows(track.clip.nodes) } })),
        }));
    }
}
fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(ids));
console.log(`[themes] ${ids.join(', ')} → ${path.relative(root, out)}`);

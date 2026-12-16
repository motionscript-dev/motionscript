import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** `MOTIONSCRIPT_HOME`, else `~/.motionscript`: where editors publish how to reach them. */
export function motionscriptHome(env: NodeJS.ProcessEnv = process.env): string {
    return env.MOTIONSCRIPT_HOME ? path.resolve(env.MOTIONSCRIPT_HOME) : path.join(os.homedir(), '.motionscript');
}

export function editorsDir(env: NodeJS.ProcessEnv = process.env): string {
    return path.join(motionscriptHome(env), 'editors');
}

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The faces this package ships, so text renders with no font declared. */
export const FONTS_DIR = path.join(packageRoot, 'fonts');

/** The built-in themes: one `<id>.theme.json` each (see `themes.ts`). */
export const THEMES_DIR = path.join(packageRoot, 'themes');

export function cliVersion(): string {
    const json = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')) as { version: string };
    return json.version;
}

import type { MotionScriptServerEngine } from '@motionscript/server';
import type { Context } from './context.js';
import { openEngine, readDocument, resolveProject, type EngineOptions, type OpenedEngine, type Project } from './project.js';
import { withSourceTheme } from './themes.js';

export interface EngineSession {
    project: Project;
    engine: MotionScriptServerEngine;
    opened: OpenedEngine;
    /** The document as read from disk, with the theme it names compiled in if it carries none, or `undefined` when a code project renders its entry's default. */
    document: unknown;
    /** What the engine logged (undeclared fonts, missing images…): mostly soft failures a render does not throw for. */
    messages: Array<{ type: string; text: string }>;
}

/** Resolves the project, opens its engine and runs `work`, closing the engine (and the GPU device) afterwards. */
export async function withEngine<T>(ctx: Context, work: (session: EngineSession) => Promise<T>, extra: Pick<EngineOptions, 'fontCache'> = {}): Promise<T> {
    const { flags, positionals, cwd } = ctx.inv;
    const project = resolveProject(cwd, positionals[0]);
    const messages: EngineSession['messages'] = [];
    const opened = await openEngine(project, {
        ...extra,
        software: flags.software,
        ffmpegPath: flags.ffmpeg,
        onMessage: (message) => {
            if (message.type === 'warn' || message.type === 'warning' || message.type === 'error') messages.push(message);
        },
    });
    if (opened.versionWarning) ctx.io.err(`warning: ${opened.versionWarning}`);
    try {
        const families = new Set(Object.values(opened.assets.manifest.font).map((f) => f.fontFamily));
        const document = project.documentPath ? withSourceTheme(readDocument(project.documentPath), project.root, families) : undefined;
        return await work({ project, engine: opened.engine, opened, document, messages });
    } finally {
        await opened.engine.close();
    }
}

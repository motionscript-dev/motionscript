import type { MotionScriptServerEngine } from '@motionscript/server';
import type { RenderIssue } from '@motionscript/core';
import type { Context } from './context.js';
import { keepIssue, lackingText } from './drawn.js';
import { CliError, errorJson } from './output.js';
import { openEngine, readDocument, resolveProject, type EngineOptions, type OpenedEngine, type Project } from './project.js';

export interface EngineSession {
    project: Project;
    engine: MotionScriptServerEngine;
    opened: OpenedEngine;
    /** The document as read from disk, or `undefined` when a code project renders its entry's default. */
    document: unknown;
    /** What the engine logged (undeclared fonts, missing images…): mostly soft failures a render does not throw for. */
    messages: Array<{ type: string; text: string }>;
    /** What a picture was drawn without: `drawn` tells them. */
    issues: RenderIssue[];
}

/** Resolves the project, opens its engine and runs `work`, closing the engine (and the GPU device) afterwards. `withoutDocument` goes on in a folder that has none. */
export async function withEngine<T>(ctx: Context, work: (session: EngineSession) => Promise<T>, { withoutDocument, ...extra }: Pick<EngineOptions, 'fontCache'> & { withoutDocument?: boolean } = {}): Promise<T> {
    const { flags, positionals, cwd } = ctx.inv;
    const project = resolveProject(cwd, positionals[0], withoutDocument);
    const messages: EngineSession['messages'] = [];
    const issues: EngineSession['issues'] = [];
    const opened = await openEngine(project, {
        ...extra,
        software: flags.software,
        ffmpegPath: flags.ffmpeg,
        onMessage: (message) => {
            if (message.type === 'warn' || message.type === 'warning' || message.type === 'error') messages.push(message);
        },
        onIssue: (issue) => keepIssue({ issues, messages }, issue),
    });
    if (opened.versionWarning) ctx.io.err(`warning: ${opened.versionWarning}`);
    try {
        const document = project.documentPath ? readDocument(project.documentPath) : undefined;
        return await work({ project, engine: opened.engine, opened, document, messages, issues });
    } catch (error) {
        if (issues.length === 0) throw error;
        // It may well have failed for want of what is missing.
        const { code, message, fix, ...details } = errorJson(error).error;
        throw new CliError([message, ...lackingText(issues)].join('\n'), fix, code, (error as { exitCode?: number }).exitCode ?? 1, { ...details, notDrawn: issues });
    } finally {
        await opened.engine.close();
    }
}

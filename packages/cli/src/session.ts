import type { MotionScriptServerEngine } from '@motionscript/server';
import type { RenderIssue } from '@motionscript/core';
import type { Context } from './context.js';
import { keepIssue, lackingText } from './drawn.js';
import { CliError, errorJson } from './output.js';
import { openEngine, readDocument, resolveProject, type EngineOptions, type OpenedEngine, type Project } from './project.js';
import { componentShaders, namedIssue, refuseShaderFiles, withShaderFiles, type ShaderFile } from './shader-files.js';
import { withSourceTheme } from './themes.js';
import type { CheckIssue } from './commands/check.js';
import { addsType } from './kit-parts.js';

export interface EngineSession {
    project: Project;
    engine: MotionScriptServerEngine;
    opened: OpenedEngine;
    /** The document as read from disk, with the text of the shader files it names and the theme it names compiled in if it carries none, or `undefined` when a code project renders its entry's default. */
    document: unknown;
    /** The project's shaders that are in files: those the document names, then its components'. */
    shaders: ShaderFile[];
    /** What is wrong with the files the document names, which only `check` goes on after. */
    shaderIssues: CheckIssue[];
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
    const shaders: ShaderFile[] = [];
    const opened = await openEngine(project, {
        ...extra,
        software: flags.software,
        ffmpegPath: flags.ffmpeg,
        onMessage: (message) => {
            if (message.type === 'warn' || message.type === 'warning' || message.type === 'error') messages.push(message);
        },
        onIssue: (issue) => keepIssue({ issues, messages }, namedIssue(issue, shaders)),
    });
    if (opened.versionWarning) ctx.io.err(`warning: ${opened.versionWarning}`);
    try {
        const families = new Set(Object.values(opened.assets.manifest.font).map((f) => f.fontFamily));
        const read = withShaderFiles(project.documentPath ? readDocument(project.documentPath) : undefined, project.root);
        if (ctx.inv.command !== 'check') refuseShaderFiles(read.issues);
        shaders.push(...read.files, ...componentShaders(opened.components.found));
        const document = withSourceTheme(read.document, project.root, families);
        if (ctx.inv.command !== 'check') issues.push(...await unknownNodes(opened, document));
        return await work({ project, engine: opened.engine, opened, document, shaders, shaderIssues: read.issues, messages, issues });
    } catch (error) {
        // A document that was refused says it all itself.
        if (issues.length === 0 || (error as { code?: string }).code === 'INVALID_DOCUMENT') throw error;
        // It may well have failed for want of what is missing.
        const { code, message, fix, ...details } = errorJson(error).error;
        throw new CliError([message, ...lackingText(issues)].join('\n'), fix, code, (error as { exitCode?: number }).exitCode ?? 1, { ...details, notDrawn: issues });
    } finally {
        await opened.engine.close();
    }
}

/** The nodes the engine leaves out since it has no such type, with what is wrong with the component that should be it. */
async function unknownNodes({ engine, components }: OpenedEngine, document: unknown): Promise<RenderIssue[]> {
    if (document === undefined) return [];
    const { issues } = await engine.validate(document);
    return issues.flatMap(({ path, message }) => {
        const type = /^node type "(.*)" is not registered\.$/.exec(message)?.[1];
        if (type === undefined) return [];
        const node = path.split(/[.[\]]+/).slice(0, -1).reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], document) as { id?: string } | undefined;
        const component = components.found.find((c) => c.key === type);
        const why = component ? components.issues.filter((i) => i.severity === 'error' && i.path.startsWith(`${component.origin}/`)).map((i) => ` ${i.path}: ${i.message}`) : [];
        return [{ kind: 'missing', feature: `node:${type}`, ...(node?.id && { nodeId: node.id }), lacks: 'object', message: why.length > 0 ? `The component "${type}" does not load.${why.join('')}` : addsType(type) ? `"${type}" is a part of our Library kits and is not in this project: \`${addsType(type)}\`.` : `There is no node type "${type}": \`motionscript nodes\` lists them.` }];
    });
}

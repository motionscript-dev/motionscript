import { afterAll, describe, expect, it } from 'vitest';
import { probeEnvironment } from '../doctor.js';
import { createServerEngine } from '../server-engine.js';
import { BOOT_TIMEOUT_MS, slidingSquareProject } from './server.fixtures.js';

/** What an author or an agent asks before rendering: is this document buildable, and what can a document name. */

describe('authoring checks', () => {
    const engine = createServerEngine({ project: { nodes: [] } });

    afterAll(() => engine.close());

    it('accepts a document the registry can build', async () => {
        expect(await engine.validate(slidingSquareProject())).toEqual({ valid: true, issues: [] });
    }, BOOT_TIMEOUT_MS);

    it('reports a node type and a command the registry cannot build, which a render would draw as nothing', async () => {
        const unknownType = slidingSquareProject();
        (unknownType.tracks[0].clip.nodes[1] as { type: string }).type = 'noSuchNode';
        const unknownCommand = slidingSquareProject();
        (unknownCommand.tracks[0].clip.commands[0] as { type: string }).type = 'noSuchCommand';
        const issuesOf = async (doc: unknown) => {
            const result = await engine.validate(doc);
            expect(result.valid).toBe(false);
            return result.issues.map((i) => `${i.path}: ${i.message}`).join('\n');
        };
        expect(await issuesOf(unknownType)).toMatch(/noSuchNode/);
        expect(await issuesOf(unknownCommand)).toMatch(/noSuchCommand/);
    }, BOOT_TIMEOUT_MS);

    it('turns text that is not JSON into an issue rather than a throw', async () => {
        const result = await engine.validate('{ nope');
        expect(result.valid).toBe(false);
        expect(result.issues[0].message).toMatch(/not JSON/);
    }, BOOT_TIMEOUT_MS);

    it('validates a lone clip as well as a project', async () => {
        const clip = slidingSquareProject().tracks[0].clip;
        expect((await engine.validate(clip)).valid).toBe(true);
    }, BOOT_TIMEOUT_MS);

    it('lists the vocabulary and describes one type with its commands and their arguments', async () => {
        const vocabulary = await engine.vocabulary();
        expect(Object.keys(vocabulary.nodes)).toContain('rect');
        expect(vocabulary.commands).toContain('to');
        const rect = await engine.nodeType('rect');
        expect(rect?.properties.width?.kind).toBeTruthy();
        expect(Object.keys(rect?.commands ?? {})).toContain('moveTo');
        expect(await engine.nodeType('noSuchNode')).toBeNull();
    }, BOOT_TIMEOUT_MS);
});

describe('probeEnvironment', () => {
    it('answers every check without throwing, with a fix for each that fails', async () => {
        const report = await probeEnvironment({ softwareRender: process.platform !== 'darwin' });
        expect(report.checks.map((c) => c.id)).toEqual(['node', 'renderer', 'gpu', 'ffmpeg', 'ffprobe', 'audio']);
        for (const check of report.checks) {
            if (!check.ok) expect(check.fix, check.id).toBeTruthy();
        }
        expect(report.stills).toBe(report.checks.every((c) => c.ok || c.neededFor === 'video'));
    }, BOOT_TIMEOUT_MS);

    it('names a missing ffmpeg and how to install it', async () => {
        const report = await probeEnvironment({ ffmpegPath: '/nonexistent/ffmpeg' });
        const ffmpeg = report.checks.find((c) => c.id === 'ffmpeg');
        expect(ffmpeg?.ok).toBe(false);
        expect(ffmpeg?.fix).toMatch(/ffmpeg/);
        expect(report.video).toBe(false);
    }, BOOT_TIMEOUT_MS);
});

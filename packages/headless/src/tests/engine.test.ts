import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isEngineError } from '../errors.js';
import { createServerEngine, MotionScriptServerEngine, type ServerEngineOptions } from '../server-engine.js';
import {
    BARE_ENTRY,
    BOOT_TIMEOUT_MS,
    BROKEN_SOURCE_ENTRY,
    DEFAULT_PROJECT,
    richEntry,
    scratchProject,
    type ScratchProject,
} from './headless.fixtures.js';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** A rejection, kept as a value so a test can look at what it is. */
const failureOf = (work: Promise<unknown>) => work.then(() => null, (error: unknown) => error);

/**
 * How an engine starts, what it says when the project cannot, and how it
 * closes. Starting bundles and imports the entry and sets up the renderer; no
 * render runs here, so no GPU adapter is needed.
 */
describe('an engine', () => {
    let project: ScratchProject;
    let engine: MotionScriptServerEngine | undefined;

    const engineFor = (options: ServerEngineOptions = {}) => {
        engine = new MotionScriptServerEngine({ projectRoot: project.dir, cacheDir: project.cacheDir, onPageMessage: () => undefined, ...options });
        return engine;
    };

    beforeEach(() => {
        project = scratchProject('engine');
    });

    afterEach(async () => {
        await engine?.close();
        engine = undefined;
        project.remove();
    });

    it('does no work when built: no bundle, no import, no validation of what it was given', () => {
        const subject = createServerEngine({ projectRoot: '/nowhere', scale: 'everything' } as never);
        expect(subject).toBeInstanceOf(MotionScriptServerEngine);
        expect(subject.started).toBe(false);
    });

    describe('start()', () => {
        it('starts a project whose first import is the SDK, as a kit-only project\'s is', { timeout: BOOT_TIMEOUT_MS }, async () => {
            // A junction on Windows: a directory symlink needs Developer Mode or an elevated shell there.
            fs.symlinkSync(path.join(packageRoot, 'node_modules'), path.join(project.dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
            project.writeEntry('export { Rect } from "@motionscript/core/sdk";\nexport const nodes = [];\n');
            const subject = engineFor();

            await subject.start();

            expect(subject.started).toBe(true);
        });

        it('reads `entry` when one is given, and describes an entry with no default project as empty', async () => {
            // The default path holds an entry that throws, so the start can only succeed from `entry`.
            project.writeEntry('throw new Error("the default entry must not be read");\n');
            const other = path.join(project.dir, 'other', 'entry.ts');
            fs.mkdirSync(path.dirname(other), { recursive: true });
            fs.writeFileSync(other, BARE_ENTRY);
            const subject = engineFor({ entry: other });

            const [tracks, name, fps] = await Promise.all([subject.listTracks(), subject.projectName(), subject.fps(), subject.start()]);

            expect(subject.started).toBe(true);
            expect([tracks, name, fps]).toEqual([[], '', 0]);
        });

        it('describes the entry\'s default project', async () => {
            project.writeEntry(richEntry());
            const subject = engineFor();

            expect(await subject.listTracks()).toEqual([...DEFAULT_PROJECT.trackIds]);
            expect(await subject.projectName()).toBe(DEFAULT_PROJECT.name);
            expect(await subject.fps()).toBe(DEFAULT_PROJECT.fps);
        });

        it('says PROJECT_NOT_FOUND, naming the default entry path', async () => {
            const subject = engineFor();

            const failure = await failureOf(subject.start());

            expect(isEngineError(failure)).toBe(true);
            expect(failure).toMatchObject({ code: 'PROJECT_NOT_FOUND' });
            expect((failure as Error).message).toContain(path.join(project.dir, 'src', 'project.ts'));
            expect(subject.started).toBe(false);
        });

        it('says START_FAILED naming the cause when the entry throws as it loads', async () => {
            project.writeEntry("throw new Error('entry blew up on load');\nexport const nodes = [];\n");

            const failure = await failureOf(engineFor().start());

            expect(failure).toMatchObject({ code: 'START_FAILED' });
            expect((failure as Error).message).toContain('entry blew up on load');
        });

        it('says START_FAILED, with the compiler\'s message, for a source node that does not compile, and starts on retry once it does', async () => {
            project.writeEntry(BROKEN_SOURCE_ENTRY);
            const subject = engineFor();

            const failure = await failureOf(subject.start());
            expect(failure).toMatchObject({ code: 'START_FAILED' });
            expect((failure as Error).message).toMatch(/^The project entry failed to load: /);
            expect((failure as Error).message).toMatch(/Transform failed|Expected|Unexpected|error/i);
            expect(subject.started).toBe(false);

            // The same engine, a fixed entry: the failure was not remembered.
            project.writeEntry(richEntry());
            await subject.start();

            expect(subject.started).toBe(true);
            expect(await subject.listTracks()).toEqual([...DEFAULT_PROJECT.trackIds]);
        });
    });

    describe('close()', () => {
        it('is safe before start(), and twice', async () => {
            const subject = engineFor();
            await subject.close();
            await subject.close();
            expect(subject.started).toBe(false);
        });

        it('leaves an engine that refuses every call with CLOSED, start() synchronously', async () => {
            project.writeEntry(BARE_ENTRY);
            const subject = engineFor();
            await subject.start();
            await subject.close();

            expect(subject.started).toBe(false);
            expect(() => subject.start()).toThrow(expect.objectContaining({ code: 'CLOSED' }));
            for (const call of [subject.renderImage({}), subject.renderVideo({}), subject.listTracks(), subject.fps()]) {
                expect(await failureOf(call)).toMatchObject({ code: 'CLOSED' });
            }
        });

        it('ends a start that close() overtook', async () => {
            project.writeEntry(BARE_ENTRY);
            const subject = engineFor();

            const starting = failureOf(subject.start());
            await subject.close();

            expect(await starting).toMatchObject({ code: 'CLOSED' });
            expect(subject.started).toBe(false);
        });
    });
});

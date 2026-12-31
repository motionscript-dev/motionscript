import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as barrel from '../index.js';
import type {
    EngineErrorCode,
    FrameSelector,
    FrameSpec,
    ImageFormat,
    ParsedFrame,
    ResolvedImageFormat,
    ServerEngineOptions,
    ServerImage,
    ServerImageOptions,
    ServerVideoOptions,
    VideoCodec,
} from '../index.js';

/** Every type the barrel must carry. Missing one is a compile error, which `pnpm typecheck` reports. */
export type ListedTypes = [
    ServerEngineOptions, ServerImageOptions, ServerImage, ServerVideoOptions, EngineErrorCode,
    FrameSelector, FrameSpec, ParsedFrame, ResolvedImageFormat, VideoCodec, ImageFormat,
];

describe('the package barrel', () => {
    it('exports exactly the values the spec lists', () => {
        expect(Object.keys(barrel).sort()).toEqual([
            'EngineError',
            'MotionScriptServerEngine',
            'NODE_ASSET_EXTENSIONS',
            'NODE_ENTRY',
            'NODE_SOURCE_EXTENSIONS',
            'SHARED_DIR',
            'bundleNodeFiles',
            'componentKeyOf',
            'createServerEngine',
            'decodeImage',
            'encodeJpeg', 'encodePng',
            'isEngineError',
            'parseBitrate',
            'parseCodec',
            'parseConcurrency',
            'parseFrameSelector',
            'parseImageFormat',
            'parseScale',
            'parseSupersample',
            'parseTimeout',
            'prepareModel3D',
            'probeEnvironment',
            'toFrameSpec',
            'unpremultiply',
        ]);
    });

    it.each(['assetLoader', 'splitFrames', 'loadProject', 'createNativeEngine'])(
        'does not export %s, which is internal',
        (name) => {
            expect(barrel).not.toHaveProperty(name);
        },
    );

    it('exposes the barrel and the doctor, nothing else', () => {
        const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
        const { exports } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { exports: Record<string, unknown> };
        expect(Object.keys(exports)).toEqual(['.', './doctor']);
    });

    it('serves the doctor without loading the engine: its module imports nothing native at the top', () => {
        const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
        const source = fs.readFileSync(path.join(root, 'doctor.ts'), 'utf8');
        const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
        expect(imports).toEqual(['node:child_process', './native/ffmpeg.js']);
    });
});

import { spawnSync } from 'node:child_process';
import { locateFfmpeg } from './native/ffmpeg.js';

// Imports nothing that loads a native library at the top: this module has to answer on a machine where the renderer's
// addon, the GPU or PipeWire is the thing missing, so each is loaded inside its own check.

export type EnvironmentCheckId = 'node' | 'renderer' | 'gpu' | 'ffmpeg' | 'ffprobe' | 'audio';

export interface EnvironmentCheck {
    id: EnvironmentCheckId;
    ok: boolean;
    /** `'stills'` is needed for every render; `'video'` only for video, video clips and audio. */
    neededFor: 'stills' | 'video';
    detail: string;
    /** What to run or change, for this OS, when `ok` is false. */
    fix?: string;
}

export interface EnvironmentReport {
    platform: string;
    /** Every `'stills'` check passed. */
    stills: boolean;
    /** Every check passed. */
    video: boolean;
    checks: EnvironmentCheck[];
}

export interface ProbeOptions {
    ffmpegPath?: string;
    /** Probe wgpu's software adapter instead of the GPU, as `softwareRender` renders do. */
    softwareRender?: boolean;
}

const ENCODERS = ['libx264', 'h264_videotoolbox', 'h264_nvenc', 'libx265', 'libsvtav1', 'libaom-av1', 'libvpx-vp9', 'aac'];

/** What this machine can render, with the fix for each thing it lacks. Never throws. */
export async function probeEnvironment(options: ProbeOptions = {}): Promise<EnvironmentReport> {
    const checks: EnvironmentCheck[] = [nodeCheck()];
    const renderer = await rendererCheck();
    checks.push(renderer.check);
    checks.push(renderer.module ? gpuCheck(renderer.module, options.softwareRender) : {
        id: 'gpu', ok: false, neededFor: 'stills', detail: 'Not probed: the renderer did not load.',
    });
    checks.push(...ffmpegChecks(options.ffmpegPath));
    checks.push(await audioCheck());
    return {
        platform: `${process.platform}-${process.arch}`,
        stills: checks.every((c) => c.ok || c.neededFor !== 'stills'),
        video: checks.every((c) => c.ok),
        checks,
    };
}

function nodeCheck(): EnvironmentCheck {
    const major = Number(process.versions.node.split('.')[0]);
    return {
        id: 'node',
        ok: major >= 22,
        neededFor: 'stills',
        detail: `Node ${process.versions.node}`,
        ...(major < 22 && { fix: 'Install Node.js 22 or newer (https://nodejs.org).' }),
    };
}

type RendererModule = typeof import('@motionscript/renderer-native');

async function rendererCheck(): Promise<{ check: EnvironmentCheck; module?: RendererModule }> {
    try {
        const module = await import('@motionscript/renderer-native');
        return { check: { id: 'renderer', ok: true, neededFor: 'stills', detail: `Native renderer for ${process.platform}-${process.arch}` }, module };
    } catch (err) {
        const message = (err as Error)?.message ?? String(err);
        const missing = /not installed/.test(message);
        return {
            check: {
                id: 'renderer',
                ok: false,
                neededFor: 'stills',
                detail: message,
                fix: missing
                    ? 'Reinstall without --omit=optional (or --no-optional), so npm installs the renderer build for this machine.'
                    : 'This platform has no prebuilt renderer: macOS (arm64, x64), Linux glibc (x64, arm64) and Windows x64 do.',
            },
        };
    }
}

function gpuCheck(module: RendererModule, softwareRender?: boolean): EnvironmentCheck {
    if (softwareRender) process.env.WGPU_FORCE_FALLBACK_ADAPTER = '1';
    try {
        const probe = module.NativeRenderer.create(1, 1);
        try {
            return { id: 'gpu', ok: true, neededFor: 'stills', detail: probe.adapter_info() };
        } finally {
            probe.free();
            module.NativeRenderer.releaseDevice();
        }
    } catch (err) {
        return { id: 'gpu', ok: false, neededFor: 'stills', detail: (err as Error)?.message ?? String(err), fix: gpuFix(softwareRender) };
    }
}

function gpuFix(softwareRender?: boolean): string {
    switch (process.platform) {
        case 'linux':
            return softwareRender
                ? 'Install Mesa\'s Vulkan software driver: `sudo apt-get install mesa-vulkan-drivers`.'
                : 'No GPU adapter. On a machine without a GPU, install `mesa-vulkan-drivers` and render on the software adapter.';
        case 'darwin':
            return 'Rendering needs Metal, which every supported Mac has; macOS has no software adapter, so do not ask for one.';
        case 'win32':
            return 'Update the graphics driver; a machine without a GPU can render on the software adapter (WARP).';
        default:
            return 'No GPU adapter (Metal, Vulkan or DX12) is available.';
    }
}

function ffmpegChecks(ffmpegPath?: string): EnvironmentCheck[] {
    let tool: ReturnType<typeof locateFfmpeg>;
    try {
        tool = locateFfmpeg(ffmpegPath);
    } catch (err) {
        const fix = installFfmpeg();
        return [
            { id: 'ffmpeg', ok: false, neededFor: 'video', detail: (err as Error).message, fix },
            { id: 'ffprobe', ok: false, neededFor: 'video', detail: 'Not probed: no ffmpeg.', fix },
        ];
    }
    const version = firstLine(spawnSync(tool.ffmpeg, ['-version'], { encoding: 'utf8' }).stdout);
    const encoders = ENCODERS.filter((e) => tool.encoders.has(e));
    const h264 = encoders.some((e) => e.includes('264'));
    const probe = spawnSync(tool.ffprobe, ['-version'], { encoding: 'utf8' });
    const ffprobe = !probe.error && probe.status === 0;
    return [
        {
            id: 'ffmpeg',
            ok: h264 && tool.encoders.has('aac'),
            neededFor: 'video',
            detail: `${version || tool.ffmpeg}; encoders: ${encoders.join(', ') || 'none of the ones used'}`,
            ...(!(h264 && tool.encoders.has('aac')) && { fix: `This ffmpeg cannot encode MP4 (H.264 and AAC). ${installFfmpeg()}` }),
        },
        {
            id: 'ffprobe',
            ok: ffprobe,
            neededFor: 'video',
            detail: ffprobe ? firstLine(probe.stdout) : `${tool.ffprobe} does not run.`,
            ...(!ffprobe && { fix: `Install ffprobe beside ffmpeg (most ffmpeg packages include it). ${installFfmpeg()}` }),
        },
    ];
}

function installFfmpeg(): string {
    switch (process.platform) {
        case 'darwin':
            return 'Install ffmpeg: `brew install ffmpeg`.';
        case 'linux':
            return 'Install ffmpeg: `sudo apt-get install ffmpeg` (or your distribution\'s package).';
        case 'win32':
            return 'Install ffmpeg: `winget install Gyan.FFmpeg`, then open a new terminal.';
        default:
            return 'Install ffmpeg with ffprobe and put it on PATH.';
    }
}

async function audioCheck(): Promise<EnvironmentCheck> {
    try {
        await import('node-web-audio-api');
        return { id: 'audio', ok: true, neededFor: 'video', detail: 'Audio mixer loads' };
    } catch (err) {
        return {
            id: 'audio',
            ok: false,
            neededFor: 'video',
            detail: (err as Error)?.message ?? String(err),
            fix: process.platform === 'linux'
                ? 'Install PipeWire\'s client library: `sudo apt-get install libpipewire-0.3-0`.'
                : 'Reinstall the package: node-web-audio-api did not load.',
        };
    }
}

function firstLine(text: string | undefined): string {
    return (text ?? '').split('\n')[0].trim();
}

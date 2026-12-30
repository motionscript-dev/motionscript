// The shaders of a document compiled before there is anything to draw it on: a renderer without a picture has them made
// on the page's device, and holds them there for the surfaces to come.

import type { PrepareShadersOptions, ShaderList } from "@motionscript/core";
import { WgpuBackend, type DrawnShaders } from "../backend-wgpu";
import { addFaultTarget, watchDevice } from "./faults";

export class ShadersAhead {
    private backend: Promise<WgpuBackend> | null = null;
    private readonly stopFaults = addFaultTarget({
        queueIssue: () => {},
        remount: () => this.release(),
        halt: () => (this.backend = null),
    });

    /** Settles once all of `list` is there, or as much as there is going to be. */
    async prepare(list: ShaderList, options: PrepareShadersOptions = {}): Promise<void> {
        if (list.build !== WgpuBackend.build() || options.signal?.aborted) return;
        const asked = (this.backend ??= start());
        try {
            await (await asked).prepareDrawn(list as DrawnShaders, options);
        } catch (e) {
            if (this.backend === asked) this.release();
            throw e;
        }
    }

    stop(): void {
        this.stopFaults();
        this.release();
    }

    private release(): void {
        const gone = this.backend;
        this.backend = null;
        gone?.then((backend) => backend.destroy(), () => {});
    }
}

async function start(): Promise<WgpuBackend> {
    const backend = new WgpuBackend();
    await backend.init(new OffscreenCanvas(1, 1), 1, 1);
    watchDevice(backend.gpuDevice());
    return backend;
}

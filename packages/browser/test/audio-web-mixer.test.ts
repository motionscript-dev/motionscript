import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ManifestAssetCatalog, type AssetManifest } from "@motionscript/core";
import { DEFAULT_SAMPLE_RATE, mixAudio } from "@motionscript/runtime";
import { setAssetByteSource } from "../src/asset-bytes";
import { WebAudioMixer, webAudioPlatform } from "../src/audio/mixer";
import { SAMPLE_RATE, levelAt, request, scheduled, toneBuffer, urlOf } from "./audio.fixtures";

/**
 * The page's audio for runtime's mixer: `webAudioPlatform` reads a source through the host's byte source before the
 * network, as every other asset read in the page, and `WebAudioMixer` is the exporter's seam over it. The mix itself is
 * runtime's, tested there. Sources are blob URLs, and the addresses read are read off `fetch`.
 */

let fetched: string[];

beforeEach(() => {
    fetched = [];
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
        fetched.push(input instanceof Request ? input.url : String(input));
        return real(input, init);
    });
});

afterEach(() => {
    vi.restoreAllMocks();
    setAssetByteSource(null);
});

async function mix(
    requests: ReturnType<typeof scheduled>[],
    seconds: number,
    options: { catalog?: ManifestAssetCatalog } = {},
): Promise<AudioBuffer> {
    const out = await mixAudio(requests, seconds, { ...webAudioPlatform, sampleRate: SAMPLE_RATE, ...options });
    if (!out) throw new Error("nothing was mixed");
    return out;
}

const TONE = urlOf(toneBuffer(2, 0.5));
const manifest = (over: Partial<AssetManifest>): AssetManifest => ({ image: {}, video: {}, audio: {}, font: {}, ...over });

describe("webAudioPlatform — where a source is read from", () => {
    it("fetches a source the host's byte source does not hold", async () => {
        await mix([scheduled(request(TONE, { endAt: 1 }))], 1);

        expect(fetched).toEqual([TONE]);
    });

    it("asks the host's byte source before the network, as every other audio read does", async () => {
        const held = new Blob([await (await fetch(TONE)).arrayBuffer()], { type: "audio/wav" });
        fetched.length = 0;
        setAssetByteSource(async (src) => (src === "held/tone.wav" ? held : null));

        const out = await mix([scheduled(request("held/tone.wav", { endAt: 1 }))], 1);

        expect(fetched).toEqual([]);
        expect(levelAt(out, 0.5)).toBeCloseTo(0.5, 2);
    });

    it("asks the byte source with the address the catalog resolves, as the adapter does", async () => {
        const held = new Blob([await (await fetch(TONE)).arrayBuffer()], { type: "audio/wav" });
        fetched.length = 0;
        const asked: string[] = [];
        setAssetByteSource(async (src) => {
            asked.push(src);
            return src === "https://cdn.test/music.wav?token=t" ? held : null;
        });
        const catalog = new ManifestAssetCatalog(manifest({
            audio: { music: { src: "https://cdn.test/music.wav?token=t", duration: 2, sizeBytes: 0 } },
        }));

        const out = await mix([scheduled(request("music", { endAt: 1 }))], 1, { catalog });

        expect(asked).toEqual(["https://cdn.test/music.wav?token=t"]);
        expect(fetched).toEqual([]);
        expect(levelAt(out, 0.5)).toBeCloseTo(0.5, 2);
    });

    it("falls through to the network when the byte source has nothing", async () => {
        setAssetByteSource(async () => null);

        await mix([scheduled(request(TONE, { endAt: 1 }))], 1);

        expect(fetched).toEqual([TONE]);
    });
});

describe("WebAudioMixer", () => {
    it("mixes through mixAudio at the sample rate it was built with", async () => {
        const out = await new WebAudioMixer(22050).mix([scheduled(request(TONE, { endAt: 1 }))], 1);

        expect(out!.sampleRate).toBe(22050);
        expect(out!.length).toBe(22050);
        expect(levelAt(out!, 0.5)).toBeCloseTo(0.5, 2);
    });

    it("mixes at 44.1 kHz by default", async () => {
        const out = await new WebAudioMixer().mix([scheduled(request(TONE, { endAt: 1 }))], 1);

        expect(out!.sampleRate).toBe(DEFAULT_SAMPLE_RATE);
    });

    it("resolves a source through the catalog it was built with", async () => {
        const catalog = new ManifestAssetCatalog({
            image: {}, video: {}, font: {},
            audio: { music: { src: TONE, duration: 2, sizeBytes: 0 } },
        });

        await new WebAudioMixer(SAMPLE_RATE, catalog).mix([scheduled(request("music", { endAt: 1 }))], 1);

        expect(fetched).toEqual([TONE]);
    });

    it("answers null where mixAudio does", async () => {
        expect(await new WebAudioMixer().mix([], 3)).toBeNull();
    });
});


/** The 3D scenes of a frame as the renderer is told of them, and what is kept of each from one frame to the next. */

import { type EnvironmentData3D, type RenderIssue, type Solid, withTheme } from "@motionscript/core";
import type { Renderer } from "../../pkg/ms_renderer.js";
import type { Doc, ImageAsset, Panorama } from "../doc";
import { outlinesOf, placeOf } from "../drawn-places";
import { encodeScene3D } from "./encode";
import { GeometryTable } from "./geometry-table";
import { grayOf } from "./mask-picture";
import { type ProgramHost, ProgramTable, shaderLacks } from "./programs";
import { SharedFaces } from "./shared-faces";
import { stepIssue } from "./solid-store";
import { texelBytes, TextureTable } from "./textures";
import type { DrawnMaterials } from "./writer";

/** What is kept of one scene, and of what its renderer holds. */
class KeptScene {
    readonly textures = new TextureTable();
    readonly programs = new ProgramTable();
    geometries = new GeometryTable();
    faces = new SharedFaces();
    issues: readonly RenderIssue[] = [];
    drawn: ReadonlyMap<number, DrawnMaterials> = new Map();
    /** The ids of the panoramas its last frame named, which are those the renderer keeps. */
    panoramas = { held: new Map<Panorama, number>(), next: 1 };
    /** What the renderer was last told, in short. */
    sig: string | null = null;
    /** It was last told a subframe, a mark or outlines of its own, and must be told when there are none. */
    sampled = false;
    marked = false;
    outlined = false;
}

// After each multiply, the shift folds the high bits down. A multiply alone carries a word's bit 31 (a float's
// sign) only to bit 31, so flipping every sign of an even count of words (a path or gradient mirrored through the
// origin) would cancel out and hash the same.
function hashWords(words: ArrayLike<number>): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < words.length; i++) {
        h = Math.imul(h ^ words[i], 0x01000193);
        h ^= h >>> 15;
    }
    return h >>> 0;
}

export class Scenes3D {
    private readonly kept = new Map<number, KeptScene>();
    private sent = 0;
    /** What no scene can draw, as met. */
    readonly missing = new Set<string>();
    /** The last sync's encode (and signature) time and words. */
    encodeMs = 0;
    words = 0;

    constructor(private readonly r: Renderer) {}

    /** Ids restart with every frame's doc: what an earlier frame's scene got wrong is not this one's. */
    begin(doc: Doc): void {
        this.encodeMs = 0;
        this.words = 0;
        for (const [id, kept] of this.kept) {
            const img = doc.images[id];
            if (img?.scene3d && !img.dropped) continue;
            kept.issues = [];
            kept.faces = new SharedFaces();
        }
    }

    /** Ids are positional per frame, so a scene's id can turn into a surface or an image; the renderer drops that scene, and so must what is kept for it. */
    forget(id: number): void {
        this.kept.delete(id);
    }

    /** The scenes the renderer was told of. */
    told(): number[] {
        return [...this.kept].filter(([, kept]) => kept.sig !== null).map(([id]) => id);
    }

    drawn(id: number): ReadonlyMap<number, DrawnMaterials> | undefined {
        return this.kept.get(id)?.drawn;
    }

    /** Tells the renderer of the scene of `img`, `scale` of its pixels to one of the doc's. */
    sync(img: ImageAsset, scale: number, host: ProgramHost): void {
        let kept = this.kept.get(img.id);
        if (!kept) this.kept.set(img.id, (kept = new KeptScene()));
        const report = { unsupported: new Set<string>(), issues: [] as RenderIssue[], drawn: new Map<number, DrawnMaterials>() };
        const [pw, ph] = img.scale3d && img.single3d ? [img.width, img.height].map((side) => Math.max(1, Math.round(side * img.scale3d!)))
            : img.scale3d ? [Math.ceil(img.width * img.scale3d), Math.ceil(img.height * img.scale3d)] : [Math.round(img.width * scale), Math.round(img.height * scale)];
        const t0 = performance.now();
        const before = kept.panoramas.held, panoramas = (kept.panoramas = { held: new Map<Panorama, number>(), next: kept.panoramas.next });
        const panorama = (environment: EnvironmentData3D) => {
            const picture = img.links3d?.panorama?.(environment);
            if (!picture) return null;
            const id = panoramas.held.get(picture) ?? before.get(picture) ?? panoramas.next++;
            panoramas.held.set(picture, id);
            return { id, sun: picture.sun };
        };
        const { geometries, textures, programs } = kept, solids = img.links3d?.solids;
        const given = {
            panorama,
            pixelRatio: img.scale3d ?? pw / img.width,
            single: img.single3d,
            rays: img.rays3d,
            model: img.links3d?.model,
            solid: solids && ((s: Solid, node: string) => solids.mesh(s, node, report.issues)),
            picture: (src: string) => Boolean(img.links3d?.image?.(src)),
            mask: (src: string) => {
                const source = img.links3d?.image?.(src)?.source;
                return source ? grayOf(source) : null;
            },
        };
        const motion = img.motion3d && { ...img.motion3d, ghosts: img.ghosts?.id };
        // Encoded at sync, after the frame was recorded: its colour names resolve against the theme it was recorded in.
        const words = withTheme(img.theme3d, () => encodeScene3D(img.scene3d!, report, textures, geometries, { host, table: programs }, given, motion));
        report.issues.push(...kept.faces.find(img.scene3d!, (s) => solids?.mesh(s, "", []) ?? null, solids?.playing()));
        kept.issues = report.issues;
        kept.drawn = report.drawn;
        // A scene handed over again unchanged (every frame, when the
        // caller rebuilds its document) keeps what is already drawn.
        // One that sends geometry or copies has changed, and its words are many: they aren't read through.
        const sig = geometries.sent + geometries.copies.sent > 0 ? `sent:${this.sent++}` : `${pw}x${ph}:${words.length}:${hashWords(words)}`;
        this.encodeMs += performance.now() - t0;
        this.words += words.length;
        if (kept.sig !== sig) {
            try {
                this.r.set_scene3d(img.id, pw, ph, words);
            } catch (e) {
                // The renderer didn't take this frame's defs: start over.
                kept.geometries = new GeometryTable();
                kept.sig = null;
                kept.panoramas = { held: new Map(), next: 1 };
                throw e;
            }
            kept.sig = sig;
        }
        for (const u of report.unsupported) this.missing.add(u);
        for (const [p, id] of panoramas.held) {
            if (!before.has(p)) this.r.scene3d_env(img.id, id, new Uint8Array(p.data.buffer, p.data.byteOffset, p.data.byteLength), p.width, p.height);
        }
        this.tell(img, kept);
        this.bind(img, textures);
    }

    /** Its subframe, its mark and its outlines, and once that there are none. */
    private tell(img: ImageAsset, kept: KeptScene): void {
        if (img.sample3d) {
            const [jx, jy, lx, ly, gx, gy, part, boxes] = img.sample3d;
            this.r.scene3d_sample(img.id, boxes ? 2 : 1, jx, jy, lx, ly, gx, gy, part);
        } else if (kept.sampled) this.r.scene3d_sample(img.id, 0, 0, 0, 0, 0, 0, 0, 0);
        kept.sampled = Boolean(img.sample3d);
        if (img.mark3d) {
            const { made, entry } = placeOf(kept.drawn, img.mark3d);
            this.r.scene3d_mark(img.id, made, entry, ...img.mark3d.color);
        } else if (kept.marked) this.r.scene3d_mark(img.id, new Uint32Array(0), 0, 0, 0, 0, 0);
        kept.marked = Boolean(img.mark3d);
        if (img.outlines3d) this.r.scene3d_outline(img.id, ...outlinesOf(kept.drawn, img.outlines3d));
        else if (kept.outlined) this.r.scene3d_outline(img.id, new Uint32Array(0), new Uint32Array(0), new Float32Array(0));
        kept.outlined = Boolean(img.outlines3d);
    }

    /**
     * Uploads a scene's new data textures, and binds its images and surfaces from the image store (converted on the GPU). Image ids
     * restart with every frame's doc, so a bind made on an earlier frame can name another asset now, the scene's own target included:
     * every image and surface the scene has asked for is looked up on every sync, and bound again where its id is another.
     */
    private bind(img: ImageAsset, textures: TextureTable): void {
        const fresh = new Set(textures.pending.splice(0));
        for (const req of fresh) {
            const t = req.texture;
            if ("data" in t) this.r.scene3d_pixels(img.id, req.id, texelBytes(t, req.kind), t.width, t.height, req.kind);
        }
        for (const req of textures.all.values()) {
            const t = req.texture;
            if ("data" in t) continue;
            const source = "src" in t ? img.links3d?.image?.(t.src) : img.links3d?.surfaces?.get(t);
            if (source) {
                if (req.bound !== source.id) this.r.scene3d_bind(img.id, req.id, source.id, req.kind);
                req.bound = source.id;
            } else if (fresh.has(req)) this.missing.add("src" in t ? "image-not-loaded" : "surface");
        }
    }

    /** What the last frame's scenes got wrong, and what the GPU could not do for them. */
    issues(): RenderIssue[] {
        const gpu = this.r.scene3d_issues().map((message): RenderIssue => {
            // `draw_scenes3d`: the scene, the geometry, and what is wrong with it.
            const [, scene, def, flaw] = /^geometry (\d+) (\d+): (.*)$/s.exec(message) ?? [];
            if (flaw === undefined) {
                const refused = /^a (\w+) shader passes every check/.exec(message);
                return { kind: "shader", feature: "3d:program", message: `In 3D, ${message}.`, ...(refused && { lacks: shaderLacks(refused[1]) }) };
            }
            const table = this.kept.get(Number(scene))?.geometries;
            const nodeId = table?.nodeOf(Number(def));
            const at = nodeId && { nodeId };
            if (flaw.startsWith("`maps.size`")) return { kind: "missing", feature: "material:maps.size", message: `${flaw}.`, ...at };
            const solid = table?.solids.get(Number(def));
            if (solid) {
                const flat = solid.flattened();
                return { ...stepIssue({ step: flat.recipe.root, message: flaw }, flat, "gone"), ...at };
            }
            return { kind: "missing", feature: "mesh:geometry", message: `Something is wrong with this mesh's geometry: ${flaw}.`, ...at };
        });
        // A geometry that is sent anew each frame is another to the renderer, and the same to who reads this.
        const once = new Map(gpu.map((issue) => [JSON.stringify(issue), issue]));
        return [...[...this.kept.values()].flatMap((kept) => kept.issues), ...once.values()];
    }
}

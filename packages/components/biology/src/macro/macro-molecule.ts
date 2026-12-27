import {
    component3d, Graphics3D, Types, type FillResolved, type Loader, type NodeOf, type Values,
    // Named so the emitted type reaches these through the sdk, not core.
    type Fill as _Fill,
    type Finish as _Finish,
    type FinishResolved as _FinishResolved,
    type Node3D as _Node3D,
    type Node3DProps as _Node3DProps,
    type Stroke as _Stroke,
    type StrokeResolved as _StrokeResolved,
} from "@motionscript/sdk"
import { snapValue } from "@motionscript/sdk/component"

import type { Structure } from "../data/format"
import { bioLoader, loadedStructure } from "../data/loader"
import { structureKey } from "../data/registry"
import { structureId } from "../data/catalogue"
import { FRACTION, SPAN, lerpSubject, readSubject, subjectSources, type Subject } from "../draw/entries"
import { ACCENT, CHAIN_FILLS, FLAT, flatColor, inkEntries, inkPasses, inkUniforms, outlineWeight, type Rgba } from "../draw/ink"
import { canMorph, CHAIN_SLOTS, modelOf, readPicks, turnedLike, type Model } from "./model"
import { ballsWgsl, ribbonWgsl } from "./shader"

const state = {
    /** A Protein Data Bank code (`2DN2`), one of the catalogue's names (`hemoglobin`), or a name given to `bioRegistry.define`. */
    structure: Types.custom<string | Subject, Subject>("2DN2", { resolve: readSubject, lerp: lerpSubject, kind: "bioStructure" }),
    /** A colour for each different chain in turn; copies of one chain share it. */
    chainFills: Types.palette(CHAIN_FILLS),
    /** What the chains carry: a heme, a drug, sugars. */
    ligandFill: Types.fill("#ff9d7e", FLAT),
    /**
     * Parts to pick out: a chain (`B`), part of one (`A:50-60`), one residue (`B:6`, whose atoms then show on the
     * ribbon) or every residue of a name (`HEM`).
     */
    highlight: Types.custom<string | readonly string[], string[]>([], { resolve: readPicks, lerp: snapValue }),
    /** Laid over the parts picked out; its alpha is how much of their own colour is left. */
    highlightFill: Types.fill(ACCENT, { types: ["solid"], blend: false }),
    /** From a ribbon along each chain, at 0, to every atom at the size it is, at 1. */
    atoms: Types.number(0, FRACTION),
    /** How far the chains have moved out from the middle. */
    apart: Types.number(0, FRACTION),
    /** How much of the side facing the camera is cut away, up to half; what the chains carry stays. */
    open: Types.number(0, FRACTION),
    ...inkEntries,
    ...SPAN,
}

/**
 * A large molecule from its measured atoms: a protein, a strand of RNA, both together, or a whole virus from its
 * repeated piece. One scene unit is one nanometre, so two molecules in a scene are their true sizes; the node's
 * `scale` fits it to the picture.
 *
 * `start` and `end` draw it along each chain, or piece by piece from the bottom for one of twenty pieces or more.
 */
export const MacroMolecule = component3d({
    key: "macroMolecule",
    state,
    // It hangs in the air, so a shadow on the ground under it says nothing.
    defaults: { shadow: false },
    load: (loader, s) => loadStructures(loader, s.structure),
    commands: {
        /** Change into another structure: alike ones bend across, atom by atom, others shrink and grow. */
        morphTo: { args: ["structure"] },
        atomsTo: { args: ["atoms"] },
        apartTo: { args: ["apart"] },
        openTo: { args: ["open"] },
        highlightFillTo: { args: ["highlightFill"] },
        /** With `shading: "lit"`: change what it is made of. */
        materialTo: { args: ["roughness", "metalness", "glass"] },
        progressTo: { args: ["start", "end"] },
    },
    render: (ctx, s) => ctx.draw(ctx.declaring ? new Graphics3D().sphere({ radius: 1 }) : drawMolecule(s)),
})

export type MacroMolecule = NodeOf<typeof MacroMolecule>

type MoleculeValues = Values<typeof state>

function loadStructures(loader: Loader, subject: Subject): void {
    for (const id of subjectSources(subject)) loader.task(`bio:${structureId(id)}`, bioLoader(structureKey(id)))
}

function drawMolecule(s: MoleculeValues): Graphics3D {
    const g3 = new Graphics3D()
    const { source, like, blend } = s.structure
    const to = turned(source, like)
    if (!blend) {
        if (to) drawModel(g3, s, modelOf(to, null, s.highlight), 0, 1)
        return g3
    }
    const from = turned(blend.from, like)
    if (from && to && canMorph(from, to)) {
        drawModel(g3, s, modelOf(from, to, s.highlight), blend.t, 1)
        return g3
    }
    if (from) drawModel(g3, s, modelOf(from, null, s.highlight), 0, 1 - blend.t)
    if (to) drawModel(g3, s, modelOf(to, null, s.highlight), 0, blend.t)
    return g3
}

const turns = new WeakMap<Structure, WeakMap<Structure, Structure>>()

/** The structure as it stands after a change from `like`, so nothing turns when the change is done. */
function turned(id: string, like: string | undefined): Structure | null {
    const own = loadedStructure(id)
    const other = like === undefined ? null : loadedStructure(like)
    if (!own || !other || own === other) return own
    let held = turns.get(other)
    if (!held) turns.set(other, (held = new WeakMap()))
    let out = held.get(own)
    if (!out) held.set(own, (out = turnedLike(own, other)))
    return out
}

function drawModel(g3: Graphics3D, s: MoleculeValues, model: Model, shape: number, grow: number): void {
    if (grow <= 0) return
    const { store, copies, radius } = model
    const uniforms = {
        ...inkUniforms(s),
        colors: slotColors(s.chainFills, flatColor(s.ligandFill)).flat(),
        picked: flatColor(s.highlightFill),
        atoms: s.atoms, apart: s.apart, open: s.open, start: s.start, end: s.end, shape, grow, radius, pieces: model.pieces,
    }
    const weight = outlineWeight(s.stroke)
    // Far enough for a molecule fully apart, or for a piece on its way in.
    const reach = radius * 3
    const balls = s.atoms > 0 ? model.balls : model.carried
    if (balls > 0) {
        const options = { uniforms: { ...uniforms, count: balls }, buffers: { atoms: store.buffers.atoms, chains: store.buffers.chains, copies: store.buffers.copies }, reach }
        for (const pass of inkPasses(ballsWgsl, s, options, weight)) {
            g3.particles({ count: balls * copies, geometry: s.atoms > 0 ? model.ball : model.carriedBall, ...pass })
        }
    }
    if (model.ribbon && s.atoms < 1) {
        const options = { uniforms: { ...uniforms, count: 1 }, buffers: { ribbon: store.buffers.ribbon, chains: store.buffers.chains, copies: store.buffers.copies }, reach }
        for (const pass of inkPasses(ribbonWgsl, s, options, weight)) g3.particles({ count: copies, geometry: model.ribbon, ...pass })
    }
}

/** The shader's sixteen colours: the chains', cycled, then a ligand's and the darker one of an ion in it. */
function slotColors(chainFills: readonly (readonly FillResolved[])[], ligand: Rgba): Rgba[] {
    const chains = chainFills.length > 0 ? chainFills.map((fill) => flatColor(fill)) : [[0.6, 0.6, 0.6, 1] as Rgba]
    const ion: Rgba = [ligand[0] * 0.42, ligand[1] * 0.2, ligand[2] * 0.3, 1]
    return [...Array.from({ length: CHAIN_SLOTS }, (_, i) => chains[i % chains.length] as Rgba), ligand, ion, ligand, ligand]
}

import type { PolymerKind } from "./chemistry"

/** Bumped when a file's shape changes; it is also the first part of every key. */
export const BIO_DATA_FORMAT = 1
export const BIO_DATA_VERSION = `v${BIO_DATA_FORMAT}`

/** One chain of a structure, or what one of its chains carries (`ligand`: a heme, a drug, sugars, ions). */
export interface StructureChain {
    /** The name papers use: `A`, `B`. A ligand has the name of the chain it sits with. */
    readonly id: string
    readonly kind: PolymerKind | "ligand"
    /** Which of the structure's different molecules this is a copy of: two alpha chains share one. */
    readonly entity: number
    readonly name: string
    /** Its residues, `from` up to and not including `to`. */
    readonly from: number
    readonly to: number
}

/** How a stretch of chain is folded. */
export const LOOP = 0
export const HELIX = 1
export const SHEET = 2

/** A molecule's measured atoms, in nanometres about its own middle. */
export interface Structure {
    readonly id: string
    readonly title: string
    readonly credit: string
    /** `trace` holds only what a ribbon and a bead per residue need: a ribosome is 150,000 atoms otherwise. */
    readonly detail: "atoms" | "trace"
    readonly positions: Float32Array
    readonly elements: Uint8Array
    /** The names atoms and residues are given by, each once. */
    readonly names: readonly string[]
    readonly atomNames: Uint16Array
    readonly residueNames: Uint16Array
    /** The residue numbers papers use. */
    readonly residueNumbers: Int32Array
    /** Where each residue's atoms start, and one more for where the last ends. */
    readonly residueStarts: Uint32Array
    /** `LOOP`, `HELIX` or `SHEET` for each residue. */
    readonly folds: Uint8Array
    readonly chains: readonly StructureChain[]
    /** Where each copy stands: three rows of a turn and a shift, twelve numbers a copy. One copy is the file as it is. */
    readonly copies: Float32Array
}

/** A small molecule: atoms, and the bonds between them. */
export interface Compound {
    readonly id: string
    readonly name: string
    readonly formula: string
    readonly positions: Float32Array
    readonly elements: Uint8Array
    readonly atomNames: readonly string[]
    /** `[atom, atom, order]`; an aromatic bond keeps the single or double it is written as. */
    readonly bonds: readonly (readonly [number, number, number])[]
}

/** A structure as its file holds it: columns of little-endian numbers in base64. */
export interface StructureFile {
    readonly format: number
    readonly kind: "structure"
    readonly id: string
    readonly title: string
    readonly credit: string
    readonly detail: "atoms" | "trace"
    /** Nanometres to one step of `positions`. */
    readonly step: number
    readonly positions: string
    readonly elements: string
    readonly names: readonly string[]
    readonly atomNames: string
    readonly residueNames: string
    readonly residueNumbers: string
    readonly residueStarts: string
    readonly folds: string
    readonly chains: readonly (readonly [id: string, kind: string, entity: number, name: string, from: number, to: number])[]
    readonly copies: readonly number[]
}

export interface CompoundFile {
    readonly format: number
    readonly kind: "compound"
    readonly id: string
    readonly name: string
    readonly formula: string
    /** `[element, name, x, y, z]` in nanometres. */
    readonly atoms: readonly (readonly [number, string, number, number, number])[]
    readonly bonds: readonly (readonly [number, number, number])[]
}

/** What `v1/index` lists, for a picker. */
export interface BioIndex {
    readonly format: number
    readonly structures: readonly { readonly id: string; readonly name: string; readonly title: string; readonly radius: number; readonly copies: number }[]
    readonly compounds: readonly { readonly id: string; readonly name: string; readonly formula: string; readonly radius: number }[]
}

function toBase64(array: Int16Array | Uint8Array | Uint16Array | Int32Array | Uint32Array): string {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength)
    let text = ""
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return btoa(text)
}

function fromBase64(text: string): ArrayBuffer {
    const binary = atob(text)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes.buffer
}

export function encodeStructure(s: Structure): StructureFile {
    let reach = 0
    for (const v of s.positions) reach = Math.max(reach, Math.abs(v))
    // A thousandth of a nanometre is finer than any scan; a structure too wide for it in 16 bits takes a coarser step.
    const step = Math.max(0.001, reach / 32000)
    return {
        format: BIO_DATA_FORMAT,
        kind: "structure",
        id: s.id,
        title: s.title,
        credit: s.credit,
        detail: s.detail,
        step,
        positions: toBase64(Int16Array.from(s.positions, (v) => Math.round(v / step))),
        elements: toBase64(s.elements),
        names: s.names,
        atomNames: toBase64(s.atomNames),
        residueNames: toBase64(s.residueNames),
        residueNumbers: toBase64(s.residueNumbers),
        residueStarts: toBase64(s.residueStarts),
        folds: toBase64(s.folds),
        chains: s.chains.map((c) => [c.id, c.kind, c.entity, c.name, c.from, c.to]),
        copies: Array.from(s.copies, (v) => Number(v.toFixed(6))),
    }
}

export function decodeStructure(file: StructureFile): Structure {
    if (file.format !== BIO_DATA_FORMAT) throw new Error(`structure ${file.id} is format ${file.format}; this release reads ${BIO_DATA_FORMAT}`)
    return {
        id: file.id,
        title: file.title,
        credit: file.credit,
        detail: file.detail,
        positions: Float32Array.from(new Int16Array(fromBase64(file.positions)), (v) => v * file.step),
        elements: new Uint8Array(fromBase64(file.elements)),
        names: file.names,
        atomNames: new Uint16Array(fromBase64(file.atomNames)),
        residueNames: new Uint16Array(fromBase64(file.residueNames)),
        residueNumbers: new Int32Array(fromBase64(file.residueNumbers)),
        residueStarts: new Uint32Array(fromBase64(file.residueStarts)),
        folds: new Uint8Array(fromBase64(file.folds)),
        chains: file.chains.map(([id, kind, entity, name, from, to]) => ({ id, kind: kind as StructureChain["kind"], entity, name, from, to })),
        copies: Float32Array.from(file.copies),
    }
}

export function encodeCompound(c: Compound): CompoundFile {
    const at = (i: number) => Number((c.positions[i] as number).toFixed(4))
    return {
        format: BIO_DATA_FORMAT,
        kind: "compound",
        id: c.id,
        name: c.name,
        formula: c.formula,
        atoms: c.atomNames.map((name, i) => [c.elements[i] as number, name, at(i * 3), at(i * 3 + 1), at(i * 3 + 2)]),
        bonds: c.bonds,
    }
}

export function decodeCompound(file: CompoundFile): Compound {
    if (file.format !== BIO_DATA_FORMAT) throw new Error(`compound ${file.id} is format ${file.format}; this release reads ${BIO_DATA_FORMAT}`)
    return {
        id: file.id,
        name: file.name,
        formula: file.formula,
        positions: Float32Array.from(file.atoms.flatMap(([, , x, y, z]) => [x, y, z])),
        elements: Uint8Array.from(file.atoms, ([element]) => element),
        atomNames: file.atoms.map(([, name]) => name),
        bonds: file.bonds,
    }
}

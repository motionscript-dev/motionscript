import { centroid, compose, IDENTITY, placePoint, type Placement } from "../model/matrix"
import {
    atomicNumber, elementOf, elementSymbol, HYDROGEN, isMetal, isPreparation, isWater, residueKind, residueLetter, type PolymerKind,
} from "./chemistry"
import { readCif, type CifTable } from "./cif"
import {
    decodeCompound, decodeStructure, HELIX, LOOP, SHEET,
    type Compound, type CompoundFile, type Structure, type StructureChain, type StructureFile,
} from "./format"

/** Ångströms, which every molecule file is written in, to nanometres. */
const NM = 0.1

/** More lone ions than this are the salt a sample was kept in, not part of the molecule. */
const MOST_IONS = 24
const SHIELDS: ReadonlySet<string> = new Set(["NA", "MG", "K", "MN"])

interface RawResidue {
    readonly name: string
    readonly number: number
    /** The number the file's own tables call it by. */
    readonly key: string
    readonly atoms: { name: string; element: number; at: [number, number, number] }[]
}

interface RawChain {
    readonly key: string
    readonly id: string
    readonly kind: PolymerKind | "ligand"
    readonly entity: string
    readonly name: string
    readonly residues: RawResidue[]
}

interface RawFold {
    readonly chain: string
    readonly from: string
    readonly to: string
    readonly fold: number
}

/** Chains and the placements each is repeated by. */
interface RawCopies {
    readonly chains: ReadonlySet<string>
    readonly placements: readonly Placement[]
}

interface RawStructure {
    readonly id: string
    readonly title: string
    readonly credit: string
    readonly chains: RawChain[]
    readonly folds: readonly RawFold[]
    readonly copies: readonly RawCopies[]
}

class ChainBuilder {
    private readonly chains = new Map<string, RawChain>()
    private lastChain = ""
    private lastResidue = ""

    add(chain: Omit<RawChain, "residues">, residue: Omit<RawResidue, "atoms">, name: string, element: number, at: [number, number, number]): void {
        let held = this.chains.get(chain.key)
        if (!held) this.chains.set(chain.key, (held = { ...chain, residues: [] }))
        const key = `${residue.key}|${residue.name}`
        if (chain.key !== this.lastChain || key !== this.lastResidue) held.residues.push({ ...residue, atoms: [] })
        this.lastChain = chain.key
        this.lastResidue = key
        const atoms = (held.residues[held.residues.length - 1] as RawResidue).atoms
        // The second place a loose side chain was seen in: the first is kept, whatever the file calls it.
        if (!atoms.some((atom) => atom.name === name)) atoms.push({ name, element, at })
    }

    done(): RawChain[] {
        return [...this.chains.values()]
    }
}

// mmCIF

const STRUCTURE_TABLES = new Set([
    "_entry", "_struct", "_entity", "_entity_poly", "_atom_site", "_struct_conf", "_struct_sheet_range", "_citation", "_citation_author",
    "_pdbx_struct_assembly_gen", "_pdbx_struct_oper_list",
])

function cifStructure(text: string, id: string): RawStructure {
    const tables = readCif(text, STRUCTURE_TABLES)
    const value = (category: string, column: string) => tables.get(category)?.column(column)(0) ?? ""
    const kinds = new Map<string, PolymerKind>()
    const poly = tables.get("_entity_poly")
    if (poly) {
        const entity = poly.column("entity_id")
        const type = poly.column("type")
        for (let i = 0; i < poly.rows; i++) {
            if (type(i).includes("peptide")) kinds.set(entity(i), "protein")
            else if (type(i).includes("nucleotide")) kinds.set(entity(i), "nucleic")
        }
    }
    const descriptions = new Map<string, string>()
    const entities = tables.get("_entity")
    if (entities) {
        const entity = entities.column("id")
        const description = entities.column("pdbx_description")
        for (let i = 0; i < entities.rows; i++) descriptions.set(entity(i), description(i))
    }
    const entry = (id || value("_entry", "id")).toUpperCase()
    return {
        id: entry,
        title: value("_struct", "title"),
        credit: cifCredit(tables, entry),
        chains: cifChains(tables.get("_atom_site"), kinds, descriptions),
        folds: [...cifFolds(tables.get("_struct_conf"), HELIX), ...cifFolds(tables.get("_struct_sheet_range"), SHEET)],
        copies: cifCopies(tables.get("_pdbx_struct_assembly_gen"), tables.get("_pdbx_struct_oper_list")),
    }
}

function cifCredit(tables: ReadonlyMap<string, CifTable>, entry: string): string {
    const authors = tables.get("_citation_author")
    const first = authors?.column("name")(0).split(",")[0] ?? ""
    const year = tables.get("_citation")?.column("year")(0) ?? ""
    const people = first === "" ? "" : `, ${first}${(authors?.rows ?? 0) > 1 ? " et al." : ""}`
    return `PDB ${entry}${people}${year === "" ? "" : ` ${year}`}`
}

function cifChains(table: CifTable | undefined, kinds: ReadonlyMap<string, PolymerKind>, descriptions: ReadonlyMap<string, string>): RawChain[] {
    if (!table) return []
    const chain = table.column("label_asym_id", "auth_asym_id")
    const authChain = table.column("auth_asym_id", "label_asym_id")
    const entity = table.column("label_entity_id")
    const residue = table.column("auth_comp_id", "label_comp_id")
    const number = table.column("auth_seq_id", "label_seq_id")
    const key = table.column("label_seq_id", "auth_seq_id")
    const name = table.column("label_atom_id", "auth_atom_id")
    const symbol = table.column("type_symbol")
    const model = table.column("pdbx_PDB_model_num")
    const xyz = [table.column("Cartn_x"), table.column("Cartn_y"), table.column("Cartn_z")]
    const builder = new ChainBuilder()
    const firstModel = model(0)
    for (let i = 0; i < table.rows && model(i) === firstModel; i++) {
        const comp = residue(i)
        if (isWater(comp)) continue
        const kind = kinds.size > 0 ? kinds.get(entity(i)) : residueKind(comp)
        const element = elementOf(symbol(i), name(i), kind != null)
        const at = xyz.map((read) => Number(read(i) || NaN) * NM) as [number, number, number]
        if (element === HYDROGEN || !at.every(Number.isFinite)) continue
        builder.add(
            { key: chain(i), id: authChain(i), kind: kind ?? "ligand", entity: entity(i) || comp, name: descriptions.get(entity(i)) ?? comp },
            { name: comp, number: Number(number(i)) || 0, key: key(i) },
            name(i), element, at,
        )
    }
    return builder.done()
}

function* cifFolds(table: CifTable | undefined, fold: number): Generator<RawFold> {
    if (!table) return
    const type = table.column("conf_type_id")
    const chain = table.column("beg_label_asym_id", "beg_auth_asym_id")
    const from = table.column("beg_label_seq_id", "beg_auth_seq_id")
    const to = table.column("end_label_seq_id", "end_auth_seq_id")
    for (let i = 0; i < table.rows; i++) {
        // Turns share the helices' table under another type; a sheet's has none.
        if (type(i) !== "" && !type(i).startsWith("HELX")) continue
        yield { chain: chain(i), from: from(i), to: to(i), fold }
    }
}

/** `1`, `1,2`, `(1-60)` and `(X0)(1-10,21-25)`, which is every one of the first list after every one of the second. */
function operationNames(expression: string): string[][] {
    const lists = expression.includes("(") ? [...expression.matchAll(/\(([^)]*)\)/g)].map((m) => m[1] as string) : [expression]
    const expanded = lists.map((list) => list.split(",").flatMap((part) => {
        const range = /^\s*(\d+)-(\d+)\s*$/.exec(part)
        if (!range) return [part.trim()]
        const [from, to] = [Number(range[1]), Number(range[2])]
        return Array.from({ length: to - from + 1 }, (_, i) => String(from + i))
    }))
    return expanded.reduce<string[][]>((all, list) => all.flatMap((names) => list.map((name) => [...names, name])), [[]])
}

function cifCopies(generated: CifTable | undefined, operations: CifTable | undefined): RawCopies[] {
    if (!generated || !operations || generated.rows === 0) return []
    const placements = new Map<string, Placement>()
    const name = operations.column("id")
    const cells = [1, 2, 3].flatMap((row) => [
        ...[1, 2, 3].map((col) => operations.column(`matrix[${row}][${col}]`)),
        operations.column(`vector[${row}]`),
    ])
    for (let i = 0; i < operations.rows; i++) placements.set(name(i), cells.map((read, k) => Number(read(i)) * (k % 4 === 3 ? NM : 1)))
    const assembly = generated.column("assembly_id")
    const expression = generated.column("oper_expression")
    const chains = generated.column("asym_id_list")
    const out: RawCopies[] = []
    for (let i = 0; i < generated.rows; i++) {
        // The first is the molecule as it works in the cell; the rest are parts of it or other readings.
        if (assembly(i) !== assembly(0)) continue
        out.push({
            chains: new Set(chains(i).split(",").map((c) => c.trim())),
            placements: operationNames(expression(i)).map((names) => names.map((n) => placements.get(n) ?? IDENTITY).reduce((a, b) => compose(a, b))),
        })
    }
    return out
}

// PDB

function pdbStructure(text: string, id: string): RawStructure {
    const builder = new ChainBuilder()
    const folds: RawFold[] = []
    const copies: { chains: Set<string>; placements: number[][] }[] = []
    const closed = new Set<string>()
    let title = ""
    let author = ""
    let entry = id
    let biomolecule = 0
    const field = (line: string, from: number, to: number) => line.slice(from - 1, to).trim()
    for (const line of text.split(/\r?\n/)) {
        const record = field(line, 1, 6)
        if (record === "ENDMDL") break
        else if (record === "HEADER") entry ||= field(line, 63, 66)
        else if (record === "TITLE") title = `${title} ${field(line, 11, 80)}`.trim()
        else if (record === "AUTHOR") author ||= field(line, 11, 80).split(",")[0] as string
        else if (record === "TER") closed.add(field(line, 22, 22) || "A")
        else if (record === "HELIX") folds.push({ chain: field(line, 20, 20) || "A", from: field(line, 22, 26), to: field(line, 34, 38), fold: HELIX })
        else if (record === "SHEET") folds.push({ chain: field(line, 22, 22) || "A", from: field(line, 23, 27), to: field(line, 34, 38), fold: SHEET })
        else if (record === "REMARK" && field(line, 8, 10) === "350") {
            const rest = line.slice(11)
            if (rest.startsWith("BIOMOLECULE:")) biomolecule++
            if (biomolecule > 1) continue
            const list = /(APPLY THE FOLLOWING TO|AND) CHAINS: *(.*)/.exec(rest)
            if (list) {
                if (list[1] !== "AND") copies.push({ chains: new Set(), placements: [] })
                for (const chain of (list[2] as string).split(",")) if (chain.trim() !== "") copies[copies.length - 1]?.chains.add(chain.trim())
            }
            const row = /BIOMT([123]) +(\d+) +(\S+) +(\S+) +(\S+) +(\S+)/.exec(rest)
            const into = copies[copies.length - 1]
            if (row && into) {
                if (row[1] === "1") into.placements.push([])
                into.placements[into.placements.length - 1]?.push(...row.slice(3, 6).map(Number), Number(row[6]) * NM)
            }
        } else if ((record === "ATOM" || record === "HETATM") && line.length >= 54) {
            const chain = field(line, 22, 22) || "A"
            const comp = field(line, 18, 20)
            if (isWater(comp)) continue
            // A modified residue is written `HETATM` like a ligand, but before its chain's end.
            const known = residueKind(comp)
            const kind = known ?? (closed.has(chain) || record === "ATOM" ? null : modifiedKind(field(line, 13, 16)))
            const name = field(line, 13, 16)
            const element = elementOf(field(line, 77, 78), name, kind !== null)
            const at = [field(line, 31, 38), field(line, 39, 46), field(line, 47, 54)].map((v) => (v === "" ? NaN : Number(v) * NM)) as [number, number, number]
            if (element === HYDROGEN || !at.every(Number.isFinite)) continue
            const key = field(line, 23, 27)
            builder.add(
                kind === null || closed.has(chain)
                    ? { key: `${chain}/${comp}/${key}`, id: chain, kind: "ligand", entity: comp, name: comp }
                    : { key: chain, id: chain, kind, entity: chain, name: `Chain ${chain}` },
                { name: comp, number: parseInt(key, 10) || 0, key },
                name, element, at,
            )
        }
    }
    const chains = builder.done()
    const listed = copies.filter((c) => c.placements.length > 0)
    return {
        id: entry.toUpperCase(),
        title,
        credit: `PDB ${entry.toUpperCase()}${author === "" ? "" : `, ${author}`}`,
        chains: sharedEntities(chains),
        folds,
        // A ligand goes wherever the chain it sits with goes.
        copies: listed.map((c) => ({ ...c, chains: new Set(chains.filter((chain) => c.chains.has(chain.id)).map((chain) => chain.key)) })),
    }
}

/** A residue the tables do not hold, met inside a chain. */
function modifiedKind(atomName: string): PolymerKind {
    return atomName.includes("'") || atomName.startsWith("OP") || atomName === "P" ? "nucleic" : "protein"
}

/** A PDB file names no molecules: chains that read the same are copies of one. */
function sharedEntities(chains: readonly RawChain[]): RawChain[] {
    const bySequence = new Map<string, string>()
    return chains.map((chain) => {
        if (chain.kind === "ligand") return chain
        const sequence = chain.residues.map((r) => residueLetter(r.name)).join("")
        if (!bySequence.has(sequence)) bySequence.set(sequence, chain.key)
        return { ...chain, entity: bySequence.get(sequence) as string }
    })
}

// Both

function buildStructure(raw: RawStructure): Structure {
    let chains = raw.chains.flatMap((chain) => (chain.kind === "ligand" ? ligandsOf(chain) : [chain]))
    const ions = chains.filter(isIon)
    if (ions.length > MOST_IONS) chains = chains.filter((chain) => !isIon(chain))
    // Round RNA and DNA these only balance the charge.
    if (chains.some((chain) => chain.kind === "nucleic")) chains = chains.filter((chain) => !isIon(chain) || !SHIELDS.has(chain.residues[0]?.name ?? ""))

    const folds = new Map<string, RawFold[]>()
    for (const fold of raw.folds) folds.set(fold.chain, [...(folds.get(fold.chain) ?? []), fold])

    const { chains: placed, placements } = placeChains(chains, raw.copies)
    // Polymers first, so a chain's place in the list is its colour's.
    placed.sort((a, b) => Number(a.kind === "ligand") - Number(b.kind === "ligand"))

    const names: string[] = []
    const nameIndex = new Map<string, number>()
    const indexOf = (name: string) => {
        let i = nameIndex.get(name)
        if (i === undefined) nameIndex.set(name, (i = names.push(name) - 1))
        return i
    }
    const positions: number[] = []
    const elements: number[] = []
    const atomNames: number[] = []
    const residueNames: number[] = []
    const residueNumbers: number[] = []
    const residueStarts: number[] = [0]
    const foldOf: number[] = []
    const entities = new Map<string, number>()
    const out: StructureChain[] = []
    for (const chain of placed) {
        const from = residueNames.length
        if (!entities.has(chain.entity)) entities.set(chain.entity, entities.size)
        const own = chain.kind === "protein" ? chainFolds(chain, folds.get(chain.key.split("#")[0] as string) ?? [], raw.folds.length > 0) : null
        chain.residues.forEach((residue, i) => {
            residueNames.push(indexOf(residue.name))
            residueNumbers.push(residue.number)
            foldOf.push(own?.[i] ?? LOOP)
            for (const atom of residue.atoms) {
                positions.push(...atom.at)
                elements.push(atom.element)
                atomNames.push(indexOf(atom.name))
            }
            residueStarts.push(elements.length)
        })
        out.push({ id: chain.id, kind: chain.kind, entity: entities.get(chain.entity) as number, name: chain.name, from, to: residueNames.length })
    }
    return centred({
        id: raw.id,
        title: raw.title,
        credit: raw.credit,
        detail: "atoms",
        positions: Float32Array.from(positions),
        elements: Uint8Array.from(elements),
        names,
        atomNames: Uint16Array.from(atomNames),
        residueNames: Uint16Array.from(residueNames),
        residueNumbers: Int32Array.from(residueNumbers),
        residueStarts: Uint32Array.from(residueStarts),
        folds: Uint8Array.from(foldOf),
        chains: out,
        copies: Float32Array.from(placements.flat()),
    })
}

function isIon(chain: RawChain): boolean {
    return chain.kind === "ligand" && chain.residues.length === 1 && chain.residues[0]?.atoms.length === 1 && isMetal(chain.residues[0].atoms[0]?.element ?? 0)
}

/** What a chain carries, each molecule on its own, without what the sample was prepared in. */
function ligandsOf(chain: RawChain): RawChain[] {
    const kept = chain.residues.filter((residue) => !isPreparation(residue.name))
    return kept.length === 0 ? [] : [{ ...chain, residues: kept }]
}

/** The chains to draw and the placements they are repeated by; when parts are repeated differently, every copy is written out. */
function placeChains(chains: RawChain[], copies: readonly RawCopies[]): { chains: RawChain[]; placements: Placement[] } {
    if (copies.length === 0) return { chains, placements: [IDENTITY] }
    const alike = copies.every((c) => JSON.stringify(c.placements) === JSON.stringify(copies[0]?.placements))
    if (alike) {
        const listed = chains.filter((chain) => copies.some((c) => c.chains.has(chain.key)))
        return { chains: listed.length > 0 ? listed : chains, placements: [...(copies[0]?.placements ?? [IDENTITY])] }
    }
    const out: RawChain[] = []
    for (const { chains: named, placements } of copies) {
        placements.forEach((placement, k) => {
            for (const chain of chains) if (named.has(chain.key)) out.push(movedChain(chain, placement, k))
        })
    }
    return { chains: out, placements: [IDENTITY] }
}

function movedChain(chain: RawChain, placement: Placement, copy: number): RawChain {
    const to = new Float32Array(3)
    return {
        ...chain,
        key: `${chain.key}#${copy}`,
        residues: chain.residues.map((residue) => ({
            ...residue,
            atoms: residue.atoms.map((atom) => {
                placePoint(placement, 0, atom.at, 0, to, 0)
                return { ...atom, at: [...to] as [number, number, number] }
            }),
        })),
    }
}

/** The structure moved so the middle of all its copies is the origin. */
export function centred(s: Structure): Structure {
    const all = placedPositions(s)
    const middle = centroid(all)
    const positions = Float32Array.from(s.positions, (v, i) => v - (middle[i % 3] as number))
    const copies = new Float32Array(s.copies.length)
    for (let c = 0; c < copies.length; c += 12) {
        const back = compose([1, 0, 0, -middle[0], 0, 1, 0, -middle[1], 0, 0, 1, -middle[2]], compose(Array.from(s.copies.subarray(c, c + 12)), [1, 0, 0, middle[0], 0, 1, 0, middle[1], 0, 0, 1, middle[2]]))
        copies.set(back, c)
    }
    return { ...s, positions, copies }
}

/** Every atom of every copy. */
export function placedPositions(s: Pick<Structure, "positions" | "copies">): Float32Array {
    const copies = s.copies.length / 12
    const out = new Float32Array(s.positions.length * copies)
    for (let c = 0; c < copies; c++) {
        for (let i = 0; i < s.positions.length; i += 3) placePoint(s.copies, c * 12, s.positions, i, out, c * s.positions.length + i)
    }
    return out
}

function chainFolds(chain: RawChain, listed: readonly RawFold[], annotated: boolean): number[] {
    if (!annotated) return measuredFolds(chain)
    const out = chain.residues.map(() => LOOP)
    for (const { from, to, fold } of listed) {
        const a = chain.residues.findIndex((r) => r.key === from)
        const b = chain.residues.findIndex((r) => r.key === to)
        if (a >= 0 && b >= a) out.fill(fold, a, b + 1)
    }
    return out
}

/** Folds read off how far apart the alpha carbons sit, for a file that lists none. */
function measuredFolds(chain: RawChain): number[] {
    const at = chain.residues.map((r) => r.atoms.find((a) => a.name === "CA")?.at)
    const gap = (i: number, j: number) => {
        const [a, b] = [at[i], at[j]]
        return a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : NaN
    }
    const near = (value: number, target: number, slack: number) => Math.abs(value - target) < slack
    const out = at.map(() => LOOP)
    const mark = (fold: number, reach: number, least: number, fits: (i: number) => boolean) => {
        for (let i = 0; i < at.length; ) {
            let run = 0
            while (i + run < at.length && fits(i + run)) run++
            if (run >= least) for (let k = i; k < Math.min(at.length, i + run + reach); k++) if (out[k] === LOOP) out[k] = fold
            i += Math.max(1, run)
        }
    }
    mark(HELIX, 3, 2, (i) => near(gap(i, i + 2), 0.55, 0.05) && near(gap(i, i + 3), 0.53, 0.07))
    mark(SHEET, 2, 2, (i) => gap(i, i + 2) > 0.6 && gap(i, i + 3) > 0.89)
    return out
}

// Small molecules

function cifCompound(text: string, id: string): Compound {
    const tables = readCif(text, new Set(["_chem_comp", "_chem_comp_atom", "_chem_comp_bond"]))
    const about = tables.get("_chem_comp")
    const atoms = tables.get("_chem_comp_atom")
    const bonds = tables.get("_chem_comp_bond")
    const name = atoms?.column("atom_id")
    const symbol = atoms?.column("type_symbol")
    const rows = Array.from({ length: atoms?.rows ?? 0 }, (_, i) => i)
    // The idealised shape, unless the dictionary has none for an atom.
    const read = (suffix: string, prefix: string) => ["x", "y", "z"].map((axis) => atoms?.column(`${prefix}Cartn_${axis}${suffix}`))
    const ideal = read("_ideal", "pdbx_model_")
    const columns = rows.every((i) => ideal.every((column) => column?.(i) !== "")) ? ideal : read("", "model_")
    const atomNames = rows.map((i) => name?.(i) ?? "")
    const a = bonds?.column("atom_id_1")
    const b = bonds?.column("atom_id_2")
    const order = bonds?.column("value_order")
    return {
        id: (about?.column("id")(0) || id).toUpperCase(),
        name: about?.column("name")(0) ?? "",
        formula: (about?.column("formula")(0) ?? "").replace(/ /g, ""),
        positions: aboutMiddle(rows.flatMap((i) => columns.map((column) => Number(column?.(i)) * NM))),
        elements: Uint8Array.from(rows, (i) => atomicNumber(symbol?.(i) ?? "")),
        atomNames,
        bonds: Array.from({ length: bonds?.rows ?? 0 }, (_, i): [number, number, number] => [
            atomNames.indexOf(a?.(i) ?? ""), atomNames.indexOf(b?.(i) ?? ""), ({ DOUB: 2, TRIP: 3 } as Record<string, number>)[order?.(i).toUpperCase() ?? ""] ?? 1,
        ]).filter(([from, to]) => from >= 0 && to >= 0),
    }
}

function sdfCompound(text: string, id: string): Compound {
    const lines = text.split(/\r?\n/)
    const counts = lines[3] ?? ""
    const atomCount = Number(counts.slice(0, 3)) || 0
    const bondCount = Number(counts.slice(3, 6)) || 0
    const atoms = lines.slice(4, 4 + atomCount)
    const elements = Uint8Array.from(atoms, (line) => atomicNumber(line.slice(31, 34)))
    const formula = new Map<string, number>()
    for (const element of elements) formula.set(elementSymbol(element), (formula.get(elementSymbol(element)) ?? 0) + 1)
    return {
        id: id.toUpperCase(),
        name: (lines[0] ?? "").trim() || id,
        formula: [...formula].map(([symbol, n]) => `${symbol}${n > 1 ? n : ""}`).join(""),
        positions: aboutMiddle(atoms.flatMap((line) => [0, 10, 20].map((from) => Number(line.slice(from, from + 10)) * NM))),
        elements,
        atomNames: atoms.map((line, i) => `${line.slice(31, 34).trim()}${i + 1}`),
        bonds: lines.slice(4 + atomCount, 4 + atomCount + bondCount).map((line) => {
            const order = Number(line.slice(6, 9))
            return [Number(line.slice(0, 3)) - 1, Number(line.slice(3, 6)) - 1, order === 2 || order === 3 ? order : 1]
        }),
    }
}

function aboutMiddle(positions: readonly number[]): Float32Array {
    const middle = centroid(positions)
    return Float32Array.from(positions, (v, i) => v - (middle[i % 3] as number))
}

export type Molecule = { readonly structure: Structure } | { readonly compound: Compound }

/**
 * Reads a molecule in any form a source hands over: this package's own JSON, text or parsed, or a file as the Protein
 * Data Bank and others serve it (mmCIF, PDB, a chemical dictionary entry, SDF). Throws on anything else.
 */
export function readMolecule(data: unknown, id = ""): Molecule {
    if (typeof data === "string") {
        if (data.trimStart().startsWith("{")) return readMolecule(JSON.parse(data), id)
        if (data.includes("_atom_site.")) return { structure: built(cifStructure(data, id), id) }
        if (data.includes("_chem_comp_atom.")) return { compound: whole(cifCompound(data, id), id) }
        if (/V2000\s*$/m.test(data.slice(0, 2000))) return { compound: whole(sdfCompound(data, id), id) }
        if (/^(ATOM {2}|HETATM)/m.test(data)) return { structure: built(pdbStructure(data, id), id) }
        throw new Error(`${id || "the file"} is not a molecule file this package reads (mmCIF, PDB, SDF or its own JSON)`)
    }
    const file = data as { kind?: string } | null
    if (file?.kind === "structure") return { structure: decodeStructure(data as StructureFile) }
    if (file?.kind === "compound") return { compound: decodeCompound(data as CompoundFile) }
    throw new Error(`${id || "the file"} is not a molecule file this package reads`)
}

function built(raw: RawStructure, id: string): Structure {
    const structure = buildStructure(raw)
    if (structure.elements.length === 0) throw new Error(`${id || "the file"} has no atoms`)
    return structure
}

function whole(compound: Compound, id: string): Compound {
    if (compound.elements.length === 0 || !compound.positions.every(Number.isFinite)) throw new Error(`${id || "the file"} has no atoms`)
    return compound
}

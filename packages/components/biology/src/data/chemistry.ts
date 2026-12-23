/** What the drawing needs to know of each element and residue. Lengths are in nanometres, the package's one unit. */

const SYMBOLS =
    "H HE LI BE B C N O F NE NA MG AL SI P S CL AR K CA SC TI V CR MN FE CO NI CU ZN GA GE AS SE BR KR RB SR Y ZR NB MO TC RU RH PD AG CD IN SN SB TE I XE CS BA LA CE PR ND PM SM EU GD TB DY HO ER TM YB LU HF TA W RE OS IR PT AU HG TL PB BI"
        .split(" ")

const NUMBERS = new Map(SYMBOLS.map((symbol, i) => [symbol, i + 1]))

export const HYDROGEN = 1
export const CARBON = 6

/** An element's atomic number, `0` for one the table does not hold. */
export function atomicNumber(symbol: string): number {
    const upper = symbol.trim().toUpperCase()
    return upper === "D" ? HYDROGEN : (NUMBERS.get(upper) ?? 0)
}

export function elementSymbol(number: number): string {
    return SYMBOLS[number - 1] ?? "X"
}

/** Bondi's van der Waals radii: how much room an atom takes. */
const VAN_DER_WAALS: Readonly<Record<number, number>> = {
    1: 0.11, 6: 0.17, 7: 0.155, 8: 0.152, 9: 0.147, 11: 0.227, 12: 0.173, 15: 0.18, 16: 0.18, 17: 0.175, 19: 0.275,
    20: 0.231, 25: 0.205, 26: 0.204, 27: 0.2, 28: 0.197, 29: 0.196, 30: 0.201, 34: 0.19, 35: 0.185, 53: 0.198,
}

export function vanDerWaalsRadius(element: number): number {
    return VAN_DER_WAALS[element] ?? 0.17
}

/** Cordero's covalent radii: half the length of a bond. */
const COVALENT: Readonly<Record<number, number>> = {
    1: 0.031, 6: 0.076, 7: 0.071, 8: 0.066, 9: 0.057, 11: 0.166, 12: 0.141, 15: 0.107, 16: 0.105, 17: 0.102, 19: 0.203,
    20: 0.176, 25: 0.139, 26: 0.132, 27: 0.126, 28: 0.124, 29: 0.132, 30: 0.122, 34: 0.12, 35: 0.12, 53: 0.139,
}

export function covalentRadius(element: number): number {
    return COVALENT[element] ?? 0.077
}

/** Elements drawn as the lone ion they are in a protein. */
export function isMetal(element: number): boolean {
    return (element >= 11 && element <= 13) || (element >= 19 && element <= 31) || (element >= 37 && element <= 50) || (element >= 55 && element <= 83)
}

const AMINO_ACIDS: Readonly<Record<string, string>> = {
    ALA: "A", ARG: "R", ASN: "N", ASP: "D", CYS: "C", GLN: "Q", GLU: "E", GLY: "G", HIS: "H", ILE: "I", LEU: "L", LYS: "K",
    MET: "M", PHE: "F", PRO: "P", SER: "S", THR: "T", TRP: "W", TYR: "Y", VAL: "V", MSE: "M", SEC: "U", PYL: "O", HYP: "P",
}

const NUCLEOTIDES: Readonly<Record<string, string>> = { A: "A", C: "C", G: "G", U: "U", DA: "A", DC: "C", DG: "G", DT: "T", T: "T" }

export type PolymerKind = "protein" | "nucleic"

/** What a residue is by its name alone, for a file that does not say; `null` when it is not part of a chain. */
export function residueKind(name: string): PolymerKind | null {
    if (name in AMINO_ACIDS) return "protein"
    if (name in NUCLEOTIDES) return "nucleic"
    return null
}

/** One letter a residue is compared by; one the tables do not hold is told apart by its own name. */
export function residueLetter(name: string): string {
    return AMINO_ACIDS[name] ?? NUCLEOTIDES[name] ?? name
}

const WATER = new Set(["HOH", "DOD", "WAT", "H2O", "TIP"])

export function isWater(name: string): boolean {
    return WATER.has(name)
}

/** What a crystal or a sample was prepared in rather than what the molecule carries: left out of a drawing. */
const PREPARATION = new Set(
    "SO4 PO4 GOL EDO PEG PGE PG4 1PE P6G MPD ACT DMS BME TRS FMT IOD BR CL EPE MES CIT NO3 SCN EOH IPA MRD UNX UNL CAC BOG LMT TMO 12P C8E".split(" "),
)

export function isPreparation(name: string): boolean {
    return PREPARATION.has(name)
}

/** An atom's element from its column when the file fills it, else from the atom's name. */
export function elementOf(declared: string, atomName: string, polymer: boolean): number {
    const stated = atomicNumber(declared)
    if (stated > 0) return stated
    const letters = atomName.toUpperCase().replace(/[^A-Z]/g, "")
    // `CA` is an alpha carbon in a chain and calcium outside one.
    if (!polymer && atomicNumber(letters.slice(0, 2)) > 0) return atomicNumber(letters.slice(0, 2))
    return atomicNumber(letters.slice(0, 1))
}

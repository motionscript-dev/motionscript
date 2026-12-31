/**
 * The molecules the package's data holds, and the everyday names a document may call them by. `scripts/generate.mjs`
 * reads this list, so a new entry here is a new file there. Any other Protein Data Bank code works the same once a
 * source has it.
 */

/** A Protein Data Bank entry, its names (the first is what a picker shows), and how its file is made. */
export interface CatalogueStructure {
    readonly id: string
    readonly names: readonly string[]
    /** Turned to lie over another entry, so the two change into each other without spinning. */
    readonly like?: string
    /** Kept without its atoms: too large to be worth their size. */
    readonly trace?: boolean
}

export interface CatalogueCompound {
    readonly id: string
    readonly names: readonly string[]
}

export const STRUCTURES: readonly CatalogueStructure[] = [
    { id: "2DN2", names: ["hemoglobin", "deoxyhemoglobin"] },
    { id: "2DN1", names: ["oxyhemoglobin"], like: "2DN2" },
    { id: "1MBN", names: ["myoglobin"] },
    { id: "1LYZ", names: ["lysozyme"] },
    { id: "3I40", names: ["insulin"] },
    { id: "1EMA", names: ["green fluorescent protein", "gfp"] },
    { id: "1CAG", names: ["collagen"] },
    { id: "1IGT", names: ["antibody", "immunoglobulin"] },
    { id: "1TIM", names: ["triose phosphate isomerase"] },
    { id: "1BL8", names: ["potassium channel"] },
    { id: "2RH1", names: ["adrenaline receptor"] },
    { id: "1OCC", names: ["cytochrome c oxidase"] },
    { id: "6CP6", names: ["atp synthase"] },
    { id: "1AON", names: ["chaperonin", "groel"], trace: true },
    { id: "6VXX", names: ["coronavirus spike", "spike"] },
    { id: "6VSB", names: ["coronavirus spike, open"], like: "6VXX" },
    { id: "1BNA", names: ["dna"] },
    { id: "1EHZ", names: ["transfer rna", "trna"] },
    { id: "1AOI", names: ["nucleosome"] },
    { id: "5F9R", names: ["crispr", "cas9"] },
    { id: "1ZAA", names: ["zinc finger"] },
    { id: "1TUP", names: ["p53"] },
    { id: "1I6H", names: ["rna polymerase"], trace: true },
    { id: "7K00", names: ["bacterial ribosome", "ribosome"], trace: true },
    { id: "6QZP", names: ["human ribosome"], trace: true },
    { id: "1A34", names: ["satellite tobacco mosaic virus"] },
    { id: "4RHV", names: ["rhinovirus", "common cold virus"] },
    { id: "2PLV", names: ["poliovirus"] },
    { id: "1QGT", names: ["hepatitis b capsid"] },
    { id: "1LP3", names: ["adeno-associated virus", "aav"] },
    { id: "2MS2", names: ["ms2 bacteriophage"] },
    { id: "5IRE", names: ["zika virus"] },
]

export const COMPOUNDS: readonly CatalogueCompound[] = [
    { id: "HOH", names: ["water"] },
    { id: "OXY", names: ["oxygen"] },
    { id: "HDZ", names: ["nitrogen"] },
    { id: "CO2", names: ["carbon dioxide"] },
    { id: "CMO", names: ["carbon monoxide"] },
    { id: "NO", names: ["nitric oxide"] },
    { id: "NH3", names: ["ammonia"] },
    { id: "PEO", names: ["hydrogen peroxide"] },
    { id: "BNZ", names: ["benzene"] },
    { id: "EOH", names: ["ethanol", "alcohol"] },
    { id: "ACN", names: ["acetone"] },
    { id: "GOL", names: ["glycerol"] },
    { id: "URE", names: ["urea"] },
    { id: "GLC", names: ["glucose"] },
    { id: "FRU", names: ["fructose"] },
    { id: "PYR", names: ["pyruvic acid", "pyruvate"] },
    { id: "LAC", names: ["lactic acid"] },
    { id: "CIT", names: ["citric acid"] },
    { id: "ATP", names: ["atp", "adenosine triphosphate"] },
    { id: "ADP", names: ["adp", "adenosine diphosphate"] },
    { id: "AMP", names: ["amp", "adenosine monophosphate"] },
    { id: "GTP", names: ["gtp"] },
    { id: "NAD", names: ["nad"] },
    { id: "FAD", names: ["fad"] },
    { id: "COA", names: ["coenzyme a"] },
    { id: "ACO", names: ["acetyl coenzyme a"] },
    { id: "HEM", names: ["heme"] },
    { id: "CLA", names: ["chlorophyll"] },
    { id: "RET", names: ["retinal"] },
    { id: "CLR", names: ["cholesterol"] },
    { id: "PLM", names: ["palmitic acid"] },
    { id: "OLA", names: ["oleic acid"] },
    { id: "GLY", names: ["glycine"] },
    { id: "ALA", names: ["alanine"] },
    { id: "CYS", names: ["cysteine"] },
    { id: "GLU", names: ["glutamic acid", "glutamate"] },
    { id: "PHE", names: ["phenylalanine"] },
    { id: "TRP", names: ["tryptophan"] },
    { id: "TYR", names: ["tyrosine"] },
    { id: "ADN", names: ["adenosine"] },
    { id: "LDP", names: ["dopamine"] },
    { id: "SRO", names: ["serotonin"] },
    { id: "ALE", names: ["adrenaline", "epinephrine"] },
    { id: "HSM", names: ["histamine"] },
    { id: "ABU", names: ["gaba"] },
    { id: "ACH", names: ["acetylcholine"] },
    { id: "ML1", names: ["melatonin"] },
    { id: "TES", names: ["testosterone"] },
    { id: "EST", names: ["estradiol", "estrogen"] },
    { id: "STR", names: ["progesterone"] },
    { id: "HCY", names: ["cortisol"] },
    { id: "T3", names: ["thyroid hormone"] },
    { id: "ASC", names: ["vitamin c", "ascorbic acid"] },
    { id: "RTL", names: ["vitamin a", "retinol"] },
    { id: "RBF", names: ["vitamin b2", "riboflavin"] },
    { id: "FOL", names: ["folic acid"] },
    { id: "BTN", names: ["biotin"] },
    { id: "VD3", names: ["vitamin d", "cholecalciferol"] },
    { id: "VDX", names: ["calcitriol"] },
    { id: "CFF", names: ["caffeine"] },
    { id: "37T", names: ["theobromine"] },
    { id: "NCT", names: ["nicotine"] },
    { id: "4DY", names: ["capsaicin"] },
    { id: "AIN", names: ["aspirin"] },
    { id: "TYL", names: ["paracetamol", "acetaminophen"] },
    { id: "IBP", names: ["ibuprofen"] },
    { id: "PNN", names: ["penicillin"] },
    { id: "TAC", names: ["tetracycline"] },
    { id: "MF8", names: ["metformin"] },
    { id: "SFX", names: ["fluoxetine"] },
    { id: "VIA", names: ["sildenafil"] },
    { id: "STI", names: ["imatinib"] },
    { id: "TA1", names: ["paclitaxel"] },
    { id: "MOI", names: ["morphine"] },
    { id: "7V7", names: ["fentanyl"] },
    { id: "COC", names: ["cocaine"] },
    { id: "TCI", names: ["thc", "tetrahydrocannabinol"] },
    { id: "7LD", names: ["lsd"] },
]

function byName(list: readonly { readonly id: string; readonly names: readonly string[] }[]): (name: string) => string {
    const ids = new Map(list.flatMap(({ id, names }) => names.map((name) => [name, id] as const)))
    return (name) => ids.get(name.trim().toLowerCase()) ?? name.trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, "-")
}

/** `hemoglobin` or `2dn2` as the code its file is named by. */
export const structureId = byName(STRUCTURES)

/** `caffeine` or `cff` as the code its file is named by. */
export const compoundId = byName(COMPOUNDS)

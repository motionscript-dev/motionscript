import { Data, type DataSource } from "@motionscript/sdk"

import { compoundId, structureId } from "./catalogue"
import { BIO_DATA_VERSION, type Compound, type Structure } from "./format"
import { readMolecule } from "./parse"

const HOST = `https://files.motionscript.dev/bio/${BIO_DATA_VERSION}`
const CREDIT = "RCSB Protein Data Bank"

/**
 * Large molecules, by Protein Data Bank code (`2DN2`). An app answers for it with its own address or function
 * in the engine's `data` option, in any form `readMolecule` takes: our JSON, mmCIF or PDB text.
 */
export const Structures = Data.collection<Structure>({
    key: "biology/structures",
    url: `${HOST}/structures/{id}.json`,
    index: "index",
    credit: CREDIT,
    read: (file, id) => {
        const molecule = readMolecule(file, id)
        if (!("structure" in molecule)) throw new Error(`"${id}" is a small molecule`)
        return molecule.structure
    },
})

/** Small molecules, by compound code (`CFF`); an app may answer with SDF or a chemical dictionary entry too. */
export const Compounds = Data.collection<Compound>({
    key: "biology/compounds",
    url: `${HOST}/compounds/{id}.json`,
    index: "index",
    credit: CREDIT,
    read: (file, id) => {
        const molecule = readMolecule(file, id)
        if (!("compound" in molecule)) throw new Error(`"${id}" is not a small molecule`)
        return molecule.compound
    },
})

/** `2DN2`, `hemoglobin` or a name of the app's own, as the item that holds it. */
export const structureItem = (id: string): DataSource<Structure> => Structures.item(structureId(id))
export const compoundItem = (id: string): DataSource<Compound> => Compounds.item(compoundId(id))

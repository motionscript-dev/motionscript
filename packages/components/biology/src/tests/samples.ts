/** A chain of glycines, one every 0.38 nm along x from residue `first`, and an iron beside its third. */
export function mmcif({ id = "TEST", length = 6, shift = 0, second = false }: { id?: string; length?: number; shift?: number; second?: boolean } = {}): string {
    const atoms: string[] = []
    let serial = 0
    const atom = (group: string, element: string, name: string, residue: string, chain: string, entity: number, seq: number | string, x: number, y: number, z: number, model = 1) =>
        atoms.push(`${group} ${++serial} ${element} ${name} . ${residue} ${chain} ${entity} ${seq} ? ${x.toFixed(3)} ${y.toFixed(3)} ${z.toFixed(3)} 1.00 ${seq === "." ? 90 : seq} ${chain} ${model}`)
    for (const [chain, z] of second ? ([["A", 0], ["B", 20]] as const) : ([["A", 0]] as const)) {
        for (let i = 0; i < length; i++) {
            const x = i * 3.8
            const y = (i % 2) * 0.8 + shift * i
            atom("ATOM", "N", "N", "GLY", chain, 1, i + 1, x - 1.2, y, z)
            atom("ATOM", "C", "CA", "GLY", chain, 1, i + 1, x, y, z)
            atom("ATOM", "C", "C", "GLY", chain, 1, i + 1, x + 1.2, y, z)
            atom("ATOM", "O", "O", "GLY", chain, 1, i + 1, x + 1.2, y + 1.2, z)
            atom("ATOM", "H", "HA", "GLY", chain, 1, i + 1, x, y - 1, z)
        }
    }
    atom("HETATM", "FE", "FE", "HEM", "C", 2, ".", 7.6, 4, 0)
    atom("HETATM", "O", "O", "HOH", "D", 3, ".", 40, 40, 40)
    atom("ATOM", "C", "CA", "GLY", "A", 1, 1, 900, 900, 900, 2)
    return `data_${id}
#
_entry.id ${id}
_struct.title 'A chain of glycines; it's made up'
loop_
_entity.id
_entity.type
_entity.pdbx_description
1 polymer 'glycine chain'
2 non-polymer HEME
3 water water
#
loop_
_atom_site.group_PDB
_atom_site.id
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.label_alt_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_entity_id
_atom_site.label_seq_id
_atom_site.pdbx_PDB_ins_code
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
_atom_site.occupancy
_atom_site.auth_seq_id
_atom_site.auth_asym_id
_atom_site.pdbx_PDB_model_num
${atoms.join("\n")}
#
`
}

const pdbAtom = (serial: number, name: string, residue: string, chain: string, seq: number, x: number, y: number, z: number, element: string, het = false) =>
    `${het ? "HETATM" : "ATOM  "}${String(serial).padStart(5)} ${(element.length === 2 ? name : ` ${name}`).padEnd(4)} ${residue.padStart(3)} ${chain}${String(seq).padStart(4)}    ${[x, y, z].map((v) => v.toFixed(3).padStart(8)).join("")}  1.00  0.00          ${element.padStart(2)}`

/** One chain of three residues that the file says stands twice, the second half a turn about z. */
export const PDB = [
    "HEADER    TEST                                    01-JAN-00   9XYZ",
    "TITLE     A CHAIN THAT STANDS TWICE",
    "REMARK 350 BIOMOLECULE: 1",
    "REMARK 350 APPLY THE FOLLOWING TO CHAINS: A",
    "REMARK 350   BIOMT1   1  1.000000  0.000000  0.000000        0.00000",
    "REMARK 350   BIOMT2   1  0.000000  1.000000  0.000000        0.00000",
    "REMARK 350   BIOMT3   1  0.000000  0.000000  1.000000        0.00000",
    "REMARK 350   BIOMT1   2 -1.000000  0.000000  0.000000        0.00000",
    "REMARK 350   BIOMT2   2  0.000000 -1.000000  0.000000        0.00000",
    "REMARK 350   BIOMT3   2  0.000000  0.000000  1.000000        0.00000",
    ...[0, 1, 2].map((i) => pdbAtom(i + 1, "CA", "ALA", "A", i + 1, 10 + i * 3.8, 0, 0, "C")),
    pdbAtom(4, "CA", "CA", "A", 90, 14, 3, 0, "CA", true),
    "END",
].join("\n")

/** Water as an SDF file. */
export const SDF = `water
  test

  3  2  0  0  0  0  0  0  0  0999 V2000
    0.0000    0.0000    0.0000 O   0  0
    0.9572    0.0000    0.0000 H   0  0
   -0.2400    0.9266    0.0000 H   0  0
  1  2  1  0
  1  3  1  0
M  END
$$$$
`

/** Formaldehyde, a double bond and two single ones, as the Protein Data Bank's dictionary writes it. */
export const COMPOUND = `data_FRM
_chem_comp.id FRM
_chem_comp.name FORMALDEHYDE
_chem_comp.formula 'C H2 O'
loop_
_chem_comp_atom.comp_id
_chem_comp_atom.atom_id
_chem_comp_atom.type_symbol
_chem_comp_atom.pdbx_model_Cartn_x_ideal
_chem_comp_atom.pdbx_model_Cartn_y_ideal
_chem_comp_atom.pdbx_model_Cartn_z_ideal
FRM C C 0.0 0.0 0.0
FRM O O 0.0 1.2 0.0
FRM H1 H 0.94 -0.54 0.0
FRM H2 H -0.94 -0.54 0.0
#
loop_
_chem_comp_bond.comp_id
_chem_comp_bond.atom_id_1
_chem_comp_bond.atom_id_2
_chem_comp_bond.value_order
FRM C O DOUB
FRM C H1 SING
FRM C H2 SING
`

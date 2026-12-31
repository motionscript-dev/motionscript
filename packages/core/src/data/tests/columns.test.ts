import { describe, expect, it } from "vitest";
import { DataShapeError, readRows, rowsOf, tableOf } from "@/data/columns";
import { parseCells } from "@/data/csv";

describe("a table from a file", () => {
    it("reads quoted cells, a doubled quote and a line break inside one", () => {
        expect(parseCells('a,b\r\n"x, ""y""\nz",2\r\n\r\n')).toEqual([["a", "b"], ['x, "y"\nz', "2"]]);
    });

    it("finds the separator of the heading row", () => {
        expect(tableOf("name;total\nNorth;1,5", "s.csv")).toEqual([{ name: "North", total: "1,5" }]);
        expect(tableOf("name\ttotal\nNorth\t2", "s.tsv")).toEqual([{ name: "North", total: "2" }]);
    });

    it("says what is wrong with a file it cannot read", () => {
        expect(() => tableOf('a\n"x', "s.csv")).toThrow(/never closed \(line 2\)/);
        expect(() => tableOf("a,a\n1,2", "s.csv")).toThrow(/two columns are called "a"/);
    });

    it("takes JSON rows as objects, as lists with headings, or under `rows`", () => {
        expect(rowsOf([["a", "b"], [1, 2]])).toEqual([{ a: 1, b: 2 }]);
        expect(rowsOf({ rows: [{ a: 1 }] })).toEqual([{ a: 1 }]);
        expect(() => rowsOf({ a: 1 })).toThrow(DataShapeError);
    });
});

describe("the columns a component asks for", () => {
    const columns = { region: "text", total: "number" } as const;

    it("types each cell, and reads a number as people write one", () => {
        expect(readRows([{ region: "North", total: "$1,200.50" }, { region: 7, total: "12%" }], columns)).toEqual([
            { region: "North", total: 1200.5 }, { region: "7", total: 12 },
        ]);
    });

    it("finds a column by the same letters, or by the name it is given", () => {
        expect(readRows([{ Region: "N", "TOTAL ": 1 }], columns)).toEqual([{ region: "N", total: 1 }]);
        expect(readRows([{ Area: "N", Sales: 1 }], columns, { region: "Area", total: "Sales" })).toEqual([{ region: "N", total: 1 }]);
    });

    it("names the column that is missing and the ones there are", () => {
        const read = () => readRows([{ Area: "N", total: 1 }], columns);
        expect(read).toThrow(/no column for "region"; it has "Area", "total"/);
        try { read(); } catch (error) { expect(error).toMatchObject({ missing: ["region"], found: ["Area", "total"] }); }
    });

    it("names the row of a cell of another type", () => {
        expect(() => readRows([{ region: "N", total: 1 }, { region: "S", total: "lots" }], columns)).toThrow(/row 2, column "total": "lots" is not a number/);
    });

    it("leaves out an optional column that is missing or blank", () => {
        expect(readRows([{ a: "1", note: "" }, { a: "2" }], { a: "number", "note?": "text", "size?": "number" })).toEqual([{ a: 1 }, { a: 2 }]);
    });
});

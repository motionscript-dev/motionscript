export class CsvError extends Error { }

const SEPARATORS = [",", ";", "\t"];

/** What the heading row is split by: the separator it has most of outside quotes. */
function separatorOf(text: string): string {
    const counts = new Map(SEPARATORS.map((separator) => [separator, 0]));
    let quoted = false;
    for (const c of text) {
        if (c === '"') quoted = !quoted;
        else if (!quoted && c === "\n") break;
        else if (!quoted && counts.has(c)) counts.set(c, counts.get(c)! + 1);
    }
    return SEPARATORS.reduce((best, each) => (counts.get(each)! > counts.get(best)! ? each : best));
}

/** RFC 4180: quoted cells may hold the separator, a doubled quote and line breaks. Every cell is text. */
export function parseCells(text: string, separator?: string): string[][] {
    const source = text.replace(/^\uFEFF/, "");
    const by = separator ?? separatorOf(source);
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = "";
    let quoted = false;
    let line = 1;
    for (let i = 0; i < source.length; i++) {
        const c = source[i];
        if (c === "\n") line++;
        if (quoted) {
            if (c !== '"') cell += c;
            else if (source[i + 1] === '"') { cell += '"'; i++; }
            else quoted = false;
        } else if (c === '"' && cell.trim() === "") {
            cell = "";
            quoted = true;
        } else if (c === by) {
            row.push(cell);
            cell = "";
        } else if (c === "\n") {
            row.push(cell);
            rows.push(row);
            row = [];
            cell = "";
        } else if (c !== "\r") {
            cell += c;
        }
    }
    if (quoted) throw new CsvError(`a quoted cell is never closed (line ${line})`);
    if (cell !== "" || row.length > 0) rows.push([...row, cell]);
    return rows.filter((cells) => cells.some((each) => each.trim() !== ""));
}

/** The rows under the heading row, by heading. */
export function parseCsv(text: string, separator?: string): Record<string, string>[] {
    const [head, ...body] = parseCells(text, separator);
    if (!head) return [];
    const names = head.map((name) => name.trim());
    const twice = names.find((name, i) => name !== "" && names.indexOf(name) !== i);
    if (twice) throw new CsvError(`two columns are called "${twice}"`);
    return body.map((cells) => Object.fromEntries(names.flatMap((name, i) => (name === "" ? [] : [[name, cells[i] ?? ""]]))));
}

/** One category of a CIF file: its columns, and every row's values one after another. */
export class CifTable {
    private readonly columns = new Map<string, number>()
    readonly values: string[] = []

    addColumn(name: string): void {
        this.columns.set(name, this.columns.size)
    }

    get rows(): number {
        return this.columns.size === 0 ? 0 : Math.floor(this.values.length / this.columns.size)
    }

    has(name: string): boolean {
        return this.columns.has(name)
    }

    /** A reader of one column by row; `""` for a column the file leaves out and for CIF's two blanks, `.` and `?`. */
    column(...names: readonly string[]): (row: number) => string {
        const width = this.columns.size
        const at = names.map((name) => this.columns.get(name)).filter((i): i is number => i !== undefined)
        return (row) => {
            for (const i of at) {
                const value = this.values[row * width + i]
                if (value !== undefined && value !== "" && value !== "." && value !== "?") return value
            }
            return ""
        }
    }
}

const SPACE = 32

/**
 * The categories of `wanted` in a CIF file, read token by token: a row may run over several lines and a value may be a
 * `;` block, so lines say nothing.
 */
export function readCif(text: string, wanted: ReadonlySet<string>): Map<string, CifTable> {
    const tables = new Map<string, CifTable>()
    let at = 0
    let quoted = false

    const next = (): string | null => {
        quoted = false
        for (;;) {
            while (at < text.length && text.charCodeAt(at) <= SPACE) at++
            if (at >= text.length) return null
            if (text[at] !== "#") break
            while (at < text.length && text[at] !== "\n") at++
        }
        const first = text[at]
        if (first === ";" && (at === 0 || text[at - 1] === "\n")) {
            const end = text.indexOf("\n;", at)
            const value = text.slice(at + 1, end < 0 ? text.length : end)
            at = end < 0 ? text.length : end + 2
            quoted = true
            // Long names are broken over lines anywhere, so the break stands for nothing.
            return value.replace(/\r?\n/g, "")
        }
        if (first === "'" || first === '"') {
            // A quote closes only before a space: `'5'-phosphate'` is one value.
            let end = at + 1
            while (end < text.length && !(text[end] === first && (end + 1 >= text.length || text.charCodeAt(end + 1) <= SPACE))) end++
            const value = text.slice(at + 1, end)
            at = end + 1
            quoted = true
            return value
        }
        const start = at
        while (at < text.length && text.charCodeAt(at) > SPACE) at++
        return text.slice(start, at)
    }

    const tableOf = (name: string): { table: CifTable | null; column: string } => {
        const dot = name.indexOf(".")
        const category = name.slice(0, dot)
        if (!wanted.has(category)) return { table: null, column: "" }
        let table = tables.get(category)
        if (!table) tables.set(category, (table = new CifTable()))
        return { table, column: name.slice(dot + 1) }
    }
    const isName = (token: string) => !quoted && token.charCodeAt(0) === 95

    let token = next()
    while (token !== null) {
        if (!quoted && token === "loop_") {
            let table: CifTable | null = null
            token = next()
            while (token !== null && isName(token)) {
                const entry = tableOf(token)
                table = entry.table
                table?.addColumn(entry.column)
                token = next()
            }
            while (token !== null && (quoted || !(isName(token) || token === "loop_" || token.startsWith("data_")))) {
                table?.values.push(token)
                token = next()
            }
        } else if (isName(token)) {
            const { table, column } = tableOf(token)
            const value = next()
            if (table && value !== null) {
                table.addColumn(column)
                table.values.push(value)
            }
            token = next()
        } else {
            token = next()
        }
    }
    return tables
}

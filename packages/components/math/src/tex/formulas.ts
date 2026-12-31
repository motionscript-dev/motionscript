import type { BoxBounds, Loader } from "@motionscript/sdk";
import { buildLatexPath, LatexNotLoaded, type LatexPathResult } from "./geometry";
import { isFormula, latexPartBounds, loadFormula } from "./typeset";

/** Formulas inside a component of your own: a graph whose labels are typeset, a mark that points at a term. */
export const Formulas = {
    /** For a component's `load`: the typesetter, and the font files each of `formulas` needs, before anything is laid out. */
    load(loader: Loader, formulas: readonly string[]): void {
        for (const latex of formulas) loadFormula(loader, latex);
    },

    /** `latex` as outlines at `fontSize`. `null` when it cannot be typeset, `undefined` while its fonts are on their way. */
    typeset(latex: string, fontSize: number): LatexPathResult | null | undefined {
        try {
            return buildLatexPath(latex, fontSize);
        } catch (error) {
            return error instanceof LatexNotLoaded ? undefined : null;
        }
    },

    /** Whether a node draws a formula, so its terms can be asked for. */
    is: (node: object): boolean => isFormula(node),

    /** The box of a term in a formula node, y-up from its centre; `null` when it has no such term. `occurrence` counts from 1. */
    partBounds: (node: object, part: string, occurrence = 1): BoxBounds | null => latexPartBounds(node, part, occurrence) ?? null,
} as const;

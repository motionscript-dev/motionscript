// `@motionscript/math/kit`: everything the package holds, for a host's tools and code built on its internals.
// Any release may change it; the root barrel is what stays.
export * from './tex';
export { Formulas } from './tex/formulas';
export {
    drawFormula, formula, formulaFrame, formulaOf, isFormula, latexPartBounds, layoutFormula, lerpMorph, loadFormula, measureFormula, Morph,
    partBoundsIn, settled, TYPESET, TYPESET_COMMANDS,
} from './tex/typeset';
export type { FormulaFrame, Morphing, TypesetValues } from './tex/typeset';
export { lerpPartFills, partPaint, readPartFills, withPartFill } from './tex/part-fills';
export type { PartFill, PartFillResolved } from './tex/part-fills';

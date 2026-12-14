/** The text attribute: one value, {@link textOps}, carries every operation on text and its style (typing lerp, typography-preset lookup, the style merge both text-default channels build on, a style's resolve/lerp pair, span flattening). */
export { textOps, TEXT_STYLE_KEYS, TEXT_SHAPING_KEYS, EMPTY_TEXT_STYLE } from "./ops";
export { letterOps, type LetterGroup, type LetterOps } from "./letters";
export type * from "./types";

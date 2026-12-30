import { currentNodeStyle } from "@motionscript/core/sdk";
import type { Theme } from "./types";

/** `theme` with its styles as this version reads them, whichever wrote it; the same object where nothing was old. */
export function currentTheme<T extends Pick<Theme, "styles">>(theme: T): T {
    // Not checked yet where `checkTheme` calls it.
    if (!Array.isArray(theme?.styles)) return theme;
    const styles = theme.styles.map((style) => (style?.props ? currentNodeStyle(style) : style));
    return styles.some((style, i) => style !== theme.styles![i]) ? { ...theme, styles } : theme;
}

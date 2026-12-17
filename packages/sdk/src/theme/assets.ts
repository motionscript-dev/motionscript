import type { Theme, ThemeAsset } from "./types";

/** One file a theme's assets name: an asset's `src`. */
export interface ThemeAssetFile {
    asset: ThemeAsset;
    src: string;
}

/** Whether `src` is a URL (`https:`, `data:`, `//host`) rather than a path beside the theme file. */
export function isAssetUrl(src: string): boolean {
    return /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith("//");
}

/** Every file `theme.assets` names, in order. */
export function themeAssetFiles(theme: Pick<Theme, "assets">): ThemeAssetFile[] {
    return (theme.assets ?? []).flatMap((asset) => (typeof asset.src === "string" ? [{ asset, src: asset.src }] : []));
}

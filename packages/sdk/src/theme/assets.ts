import type { Theme, ThemeAsset } from "./types";

/** One file a theme's assets name: an asset's `src`, or one of its per-mode `variants`. */
export interface ThemeAssetFile {
    asset: ThemeAsset;
    /** The mode a variant is for; absent for the asset's own `src`. */
    mode?: string;
    src: string;
}

/** Whether `src` is a URL (`https:`, `data:`, `//host`) rather than a path beside the theme file. */
export function isAssetUrl(src: string): boolean {
    return /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith("//");
}

/** Every file `theme.assets` names, each asset's `src` then its variants, in order. */
export function themeAssetFiles(theme: Pick<Theme, "assets">): ThemeAssetFile[] {
    return (theme.assets ?? []).flatMap((asset) => [
        ...(typeof asset.src === "string" ? [{ asset, src: asset.src }] : []),
        ...Object.entries(asset.variants ?? {}).map(([mode, src]) => ({ asset, mode, src })),
    ]);
}

/** The file `asset` is drawn from in `mode`: its variant for that mode, else its `src`. */
export function themeAssetSrc(asset: ThemeAsset, mode?: string): string {
    return (mode !== undefined ? asset.variants?.[mode] : undefined) ?? asset.src;
}

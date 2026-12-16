import type { Context } from '../context.js';
import type { Outcome } from '../output.js';
import { compile, loadThemes, matchesTag, readRecent, themeById } from '../themes.js';

/** `themes [--tag t]`: the library; `themes <id>`: one theme whole, as its file holds it. */
export async function themes(ctx: Context): Promise<Outcome> {
    const { flags, positionals } = ctx.inv;
    const library = loadThemes();
    if (positionals[0]) {
        const theme = themeById(library, positionals[0]);
        return { json: theme, text: JSON.stringify(theme, null, 2) };
    }
    const recent = readRecent(ctx.env);
    const listed = library.filter((t) => matchesTag(t, flags.tag)).map((t) => {
        const tokens = compile(t);
        return {
            id: t.id,
            name: t.name,
            description: t.description ?? '',
            tags: t.tags ?? {},
            modes: (t.modes ?? []).map((m) => m.id),
            colors: Object.fromEntries(t.colors.map((c) => [c.id, tokens.colors?.[c.id]])),
            fonts: (t.fonts ?? []).map((f) => f.family),
            entrance: t.motion?.entrance?.kind ?? null,
            lastUsed: recent.find((p) => p.id === t.id)?.at ?? null,
        };
    });
    const width = Math.max(...listed.map((t) => t.id.length), 2);
    const words = (value: string | string[] | undefined) => (Array.isArray(value) ? value : value ? [value] : []);
    return {
        json: { themes: listed },
        text: listed.length === 0
            ? `No theme is tagged "${flags.tag}".`
            : [
                ...listed.map((t) => `${t.id.padEnd(width)}  ${words(t.tags.energy).join(', ').padEnd(6)}  ${[...words(t.tags.mood), ...words(t.tags.use)].join(', ')}${t.modes.length ? `  [modes: ${t.modes.join(', ')}]` : ''}\n${' '.repeat(width + 2)}${t.description}`),
                '',
                '`motionscript themes <id>` shows one whole; `init --theme <id|auto|path>` (`--mode`) starts a project in it; `still --theme a,b,c` renders a frame in each.',
            ].join('\n'),
    };
}

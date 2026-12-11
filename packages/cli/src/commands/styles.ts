import type { Context } from '../context.js';
import type { Outcome } from '../output.js';
import { loadStyles, matchesTag, readRecent, styleById } from '../styles.js';

/** `styles [--tag t]`: the library; `styles <id>`: one style whole, theme and motion included. */
export async function styles(ctx: Context): Promise<Outcome> {
    const { flags, positionals } = ctx.inv;
    const library = loadStyles();
    if (positionals[0]) {
        const style = styleById(library, positionals[0]);
        return { json: style, text: JSON.stringify(style, null, 2) };
    }
    const recent = readRecent(ctx.env);
    const listed = library.filter((s) => matchesTag(s, flags.tag)).map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        tags: s.tags,
        colors: s.theme.colors,
        fonts: s.fonts.map((f) => f.family),
        entrance: s.motion.entrance.kind,
        lastUsed: recent.find((p) => p.id === s.id)?.at ?? null,
    }));
    const width = Math.max(...listed.map((s) => s.id.length), 2);
    return {
        json: { styles: listed },
        text: listed.length === 0
            ? `No style is tagged "${flags.tag}".`
            : [
                ...listed.map((s) => `${s.id.padEnd(width)}  ${s.tags.energy.padEnd(6)}  ${[...s.tags.mood, ...s.tags.use].join(', ')}\n${' '.repeat(width + 2)}${s.description}`),
                '',
                '`motionscript styles <id>` shows one whole; `init --style <id|auto>` starts a project in it; `still --style a,b,c` renders a frame in each.',
            ].join('\n'),
    };
}

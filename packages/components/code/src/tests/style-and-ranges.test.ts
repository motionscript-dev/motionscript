import { describe, it, expect, beforeAll } from 'vitest';
import { tags } from '@lezer/highlight';
import { CodeRanges } from '../code-range';
import { ensureHighlighter } from '../highlight';
import { compileStyle, type CodeHighlightStyle } from '../style';

beforeAll(async () => {
    await ensureHighlighter(['typescript']);
});

function styled(color: string, name = 'same-name'): CodeHighlightStyle {
    return { name, defaultColor: '#000000', rules: [{ tag: tags.keyword, color }] };
}

describe('compileStyle', () => {
    it('colours with the style it was given, not the first one compiled under its name', () => {
        const red = styled('#ff0000');
        const blue = styled('#0000ff');
        expect(compileStyle(red).style([tags.keyword])).toBe('#ff0000');
        expect(compileStyle(blue).style([tags.keyword])).toBe('#0000ff');
    });

    it('reuses the compiled highlighter for the same style object', () => {
        const style = styled('#00ff00', 'reused');
        expect(compileStyle(style)).toBe(compileStyle(style));
    });
});

describe('a code range chain through JSON', () => {
    it('serialises as its ranges', () => {
        const chain = CodeRanges.lines(2).word(1, 10, 3);
        expect(JSON.parse(JSON.stringify(chain))).toEqual(JSON.parse(JSON.stringify(chain.list)));
    });
});

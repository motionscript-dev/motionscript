import { afterEach, describe, expect, it } from 'vitest';
import { setTheme } from '@/attributes/shape/fill/color/parser';
import { textOps } from '@/attributes/text/ops';
import { Text } from "@/components/builtins/text/text";
import { attached } from '@/components/trees/node/node.fixtures';

/** Plays a `to({ fontSize })` through a stepper at `t` (0 to 1) of its duration. */
function fontSizeAt(node: Text, target: number | 'autofit', t: number): unknown {
    const step = (node as any)._prepareStep({ fontSize: target }, 1);
    step.seek(t);
    return node.fontSize;
}

describe('textOps.lerpFontSize', () => {
    it('interpolates two numbers', () => {
        expect(textOps.lerpFontSize(10, 20, 0.5)).toBe(15);
    });

    it('steps an autofit size at the midpoint rather than computing with it', () => {
        expect(textOps.lerpFontSize('autofit', 20, 0.25)).toBe('autofit');
        expect(textOps.lerpFontSize('autofit', 20, 0.5)).toBe(20);
        expect(textOps.lerpFontSize(20, 'autofit', 0.25)).toBe(20);
        expect(textOps.lerpFontSize(20, 'autofit', 0.75)).toBe('autofit');
    });
});

describe('Text – tweening fontSize across autofit', () => {
    it('never writes a non-number string while tweening from autofit to a number', () => {
        for (const t of [0, 0.25, 0.49, 0.5, 0.75, 1]) {
            const text = attached(new Text({ text: 'hi', fontSize: 'autofit' }));
            const size = fontSizeAt(text, 20, t);
            expect(size, `t = ${t}`).toBe(t < 0.5 ? 'autofit' : 20);
        }
    });

    it('ends on autofit when tweened to it from a number', () => {
        const text = attached(new Text({ text: 'hi', fontSize: 20 }));
        expect(fontSizeAt(text, 'autofit', 0.25)).toBe(20);
        expect(fontSizeAt(text, 'autofit', 1)).toBe('autofit');
    });

    it('still tweens two numbers linearly', () => {
        const text = attached(new Text({ text: 'hi', fontSize: 10 }));
        expect(fontSizeAt(text, 30, 0.5)).toBe(20);
    });
});

describe('Text – an inherited autofit', () => {
    afterEach(() => setTheme());

    it('is free to autofit from the same cascade', () => {
        setTheme({ typography: { default: { fontSize: 'autofit' } } });
        expect(attached(new Text({ text: 'hello' })).fontSize).toBe('autofit');
    });
});

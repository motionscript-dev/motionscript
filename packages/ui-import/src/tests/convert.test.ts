import { describe, expect, it } from 'vitest';
import { convert, easingOf, familyName, type ConvertOptions, type PageState } from '../convert.js';
import type { PageAnimation, PageElement, PageText } from '../page.js';

const element = (id: string, over: Partial<PageElement> = {}): PageElement => ({
    id, x: 0, y: 0, w: 100, h: 40, rotation: 0, opacity: 1, fill: null, radius: [0, 0, 0, 0],
    borders: [0, 1, 2, 3].map(() => ({ w: 0, color: null })), shadows: [], clip: false, backdrop: 0, blur: 0, z: 0, children: [], ...over,
});
const label = (id: string, text: string, over: Partial<PageText> = {}): PageText => ({ id, text, x: 10, y: 10, w: 40, h: 17, size: 14, weight: 500, italic: false, family: 'Geist Variable', spacing: 0, color: '#111111ff', ...over });
const state = (at: number, children: PageElement['children'], animations: PageAnimation[] = []): PageState => ({ at, root: element('body', { w: 480, h: 270, children }), background: '#ffffffff', animations });
const animation = (id: string, over: Partial<PageAnimation>): PageAnimation => ({ id, property: null, name: null, duration: 200, delay: 0, easing: 'linear', infinite: false, alternate: false, frames: [], ...over });
const OPTIONS: ConvertOptions = { width: 960, height: 540, scale: 2, duration: 4, prefix: 'ui-', fallbackFamily: 'Inter', images: new Map() };
const run = (...states: PageState[]) => convert(states, OPTIONS);
const node = (result: ReturnType<typeof run>, id: string) => result.nodes.find((n) => n.id === `ui-${id}`)!;

describe('convert', () => {
    it('places layers from the parent centre with y up, at video scale', () => {
        const result = run(state(0, [element('card', { x: 0, y: 0, w: 200, h: 100 })]));
        expect(node(result, 'card').props).toMatchObject({ x: -280, y: 170, width: 400, height: 200 });
        expect(node(result, 'card').parentId).toBe('ui-frame');
        expect(node(result, 'frame')).toMatchObject({ parentId: null, props: { fill: '#ffffffff', clip: true } });
    });

    it('turns a drop shadow downwards and a spread ring into an outside stroke', () => {
        const shadows = [{ x: 0, y: 4, blur: 6, spread: -1, inset: false, color: '#0000001a' }, { x: 0, y: 0, blur: 0, spread: 3, inset: false, color: '#888888ff' }];
        const card = node(run(state(0, [element('card', { shadows })])), 'card');
        expect(card.props.shadow).toEqual([{ blur: 12, offset: { x: 0, y: -8 }, spread: -2, fill: '#0000001a', inner: false }]);
        expect(card.props.stroke).toEqual([{ weight: 0, fill: '#00000000', align: 'inside' }, { weight: 6, fill: '#888888ff', align: 'outside' }]);
    });

    it('names web fonts by family and sets system ones in the fallback', () => {
        const result = run(state(0, [label('a', 'Web'), label('b', 'System', { family: '-apple-system' })]));
        expect(node(result, 'a').props.fontFamily).toBe('Geist');
        expect(node(result, 'b').props.fontFamily).toBe('Inter');
        expect(result.fonts).toEqual([{ family: 'Geist', weights: [500], italic: false }]);
    });

    it('tweens a change with the timing of the transition that carried it', () => {
        const before = element('tab', { fill: '#ffffffff' });
        const after = element('tab', { fill: '#000000ff' });
        const transition = animation('tab', { property: 'background-color', duration: 150, frames: [{ offset: 0, easing: 'linear' }], easing: 'cubic-bezier(0.4, 0, 0.2, 1)' });
        const { commands } = run(state(0, [before]), state(1, [after], [transition]));
        expect(commands).toEqual([expect.objectContaining({ type: 'fillTo', targetId: 'ui-tab', at: 1, duration: 0.15, args: { fill: '#000000ff' }, easing: easingOf('cubic-bezier(0.4, 0, 0.2, 1)') })]);
    });

    it('keeps the hue of a fill that fades in from nothing', () => {
        const fade = animation('row', { property: 'background-color' });
        const result = run(state(0, [element('row')]), state(1, [element('row', { fill: '#336699ff' })], [fade]));
        expect(node(result, 'row').props.fill).toBe('#33669900');
    });

    it('plays an entrance from its first keyframe and ends an exit when its motion does', () => {
        const enter = animation('menu', { name: 'enter', frames: [{ offset: 0, easing: 'ease-out', opacity: 0, scaleX: 0.95, scaleY: 0.95 }, { offset: 1, easing: 'linear', opacity: 1, scaleX: 1, scaleY: 1 }] });
        const exit = animation('menu', { name: 'exit', duration: 100, frames: [{ offset: 0, easing: 'ease', opacity: 1 }, { offset: 1, easing: 'linear', opacity: 0 }] });
        const result = run(state(0, []), state(1, [element('menu')], [enter]), state(2, [], [exit]));
        expect(node(result, 'menu')).toMatchObject({ startAt: 1, endAt: 2.1, props: { opacity: 0, scale: 0.95, blend: 'normal' } });
        // `scaleTo` has to tween what the layer starts with: the engine multiplies `scale` by `scaleX`.
        expect(result.commands[1].args).toEqual({ scale: 1 });
        expect(result.commands.map((c) => [c.type, c.at, c.duration])).toEqual([['fadeTo', 1, 0.2], ['scaleTo', 1, 0.2], ['fadeTo', 2, 0.1]]);
    });

    it('loops an endless animation', () => {
        const spin = animation('loader', { name: 'spin', infinite: true, duration: 1000, frames: [{ offset: 0, easing: 'linear', rotation: 0 }, { offset: 1, easing: 'linear', rotation: 360 }] });
        const { commands } = run(state(0, [element('loader')], [spin]), state(1, [element('loader')], [spin]));
        expect(commands).toEqual([expect.objectContaining({ type: 'rotateTo', args: { rotation: 360 }, duration: 1, loop: { count: null } })]);
    });

    it('starts a new layer when the words change', () => {
        const result = run(state(0, [label('title', 'Save')]), state(1, [label('title', 'Saved')]));
        expect(node(result, 'title').endAt).toBe(1);
        expect(node(result, 'title-v2')).toMatchObject({ startAt: 1, props: { text: 'Saved' } });
    });
});

describe('familyName', () => {
    it('strips what bundlers add to a family', () => {
        expect(['__Geist_Mono_a1b2c3', 'Inter Variable', 'DM_Sans_Fallback_ab12cd'].map(familyName)).toEqual(['Geist Mono', 'Inter', 'DM Sans']);
    });
});

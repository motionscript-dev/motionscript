import { describe, it, expect } from 'vitest';
import { Graphics2D } from '@/render/graphics2d';
import type { RenderContext2D } from '@/render/render-context2d';
import type { Size2D } from '@/attributes/layout/size';
import { CanvasRenderContext2D } from '@/render/canvas-render-context2d';
import { AssetDeclaration, type AssetScope } from '@/assets/scope';
import { TextStyleToken } from '@/runtime/builtin-context';
import { ManifestAssetCatalog } from '@/assets/catalog';
import type { AssetManifest } from '@/assets/manifest';
import { Node2D } from '@/components/trees/2d/node2d';
import { DefaultTextStyle, Text } from "@/components/builtins/text/text";
import { withTheme } from '@/attributes/shape/fill/color/parser';
import { attachScope } from '@/components/trees/node/node.fixtures';
import { FakeMeasureContext } from '@/runtime/runtime.fixtures';
import type { TextState } from '@/render/descriptors/text';
import { declareTree } from '@/components/trees/node/node-walk';

const scope = new FakeMeasureContext();

/** A `RenderContext2D` that records the op lists reaching the backend seam, so a
 *  test can assert what a draw actually resolved to without a surface. */
class RecorderContext extends CanvasRenderContext2D {
    readonly drawn: Graphics2D[] = [];

    protected drawGraphics(graphics: Graphics2D): void {
        this.drawn.push(graphics);
    }

    /** The state of the single `text` op in the nth recorded draw. */
    textState(index = 0): Partial<TextState> {
        const op = this.drawn[index]?.ops().find((o) => o.kind === 'text');
        if (!op || op.kind !== 'text') throw new Error(`no text op in draw ${index}`);
        return op.state;
    }

    /** The op kinds of the nth recorded draw, in order. */
    kinds(index = 0): string[] {
        return (this.drawn[index]?.ops() ?? []).map((op) => op.kind);
    }

    measureText(): Size2D { return { width: 0, height: 0 }; }
    unmount(): void { }
    execute(callback: () => void): void { callback(); }
    screenshot(): undefined { return undefined; }
    transform(): RenderContext2D { return this; }
    beginBoolean(): void { }
    endBoolean(): void { }
    beginMask(): void { }
    applyMask(): void { }
    endMask(): void { }
    beginClip(): void { }
    endClip(): void { }
    beginCamera(): void { }
    endCamera(): void { }
}

/** A bare `.text()` op with nothing but content — the shape a custom node draws
 *  when it means "use whatever the document says". */
function bareText(): Graphics2D {
    return new Graphics2D().text({ text: 'Hi', width: 100, height: 40 }).fill('white');
}


describe('text-style defaults on the render context', () => {
    it('fills an inherited family into a text op that names none', () => {
        const ctx = new RecorderContext();
        ctx.pushTextStyle({ fontFamily: 'Inter', fontWeight: 700 });
        ctx.draw(bareText());
        expect(ctx.textState()).toMatchObject({ text: 'Hi', fontFamily: 'Inter', fontWeight: 700 });
    });

    it('leaves a text op that names its own value alone', () => {
        const ctx = new RecorderContext();
        ctx.pushTextStyle({ fontFamily: 'Inter', fontSize: 64 });
        ctx.draw(new Graphics2D().text({ text: 'Hi', fontFamily: 'Fira Mono' }));
        // The op's own family wins; the size it didn't set is still inherited.
        expect(ctx.textState()).toMatchObject({ fontFamily: 'Fira Mono', fontSize: 64 });
    });

    it('never synthesises a paint op from fill/stroke/shadow defaults', () => {
        // Those are group-scoped ops in a Graphics2D, not per-shape slots — adding
        // one would change which shapes the group's paint covers.
        const ctx = new RecorderContext();
        ctx.pushTextStyle({ fill: 'red', stroke: { weight: 2, fill: 'black' }, shadow: { blur: 4 } });
        ctx.draw(new Graphics2D().text({ text: 'Hi' }));
        expect(ctx.kinds()).toEqual(['text']);
    });

    it('accumulates per key across nested scopes, inner winning', () => {
        const ctx = new RecorderContext();
        ctx.pushTextStyle({ fontFamily: 'Inter', fontSize: 32 });
        ctx.pushTextStyle({ fontSize: 64 });
        ctx.draw(bareText());
        expect(ctx.textState()).toMatchObject({ fontFamily: 'Inter', fontSize: 64 });
    });

    it('restores the enclosing scope on pop', () => {
        const ctx = new RecorderContext();
        ctx.pushTextStyle({ fontFamily: 'Inter', fontSize: 32 });
        ctx.pushTextStyle({ fontSize: 64 });
        ctx.popTextStyle();
        ctx.draw(bareText());
        expect(ctx.textState()).toMatchObject({ fontFamily: 'Inter', fontSize: 32 });
    });

    it("falls back to the theme's default typography preset with no scope open", () => {
        withTheme({ typography: { default: { fontFamily: 'Inter', fontSize: 48 } } }, () => {
            const ctx = new RecorderContext();
            ctx.draw(bareText());
            expect(ctx.textState()).toMatchObject({ fontFamily: 'Inter', fontSize: 48 });
        });
    });

    it('pushTextStyle(null) refuses both the enclosing scope and the theme default', () => {
        withTheme({ typography: { default: { fontFamily: 'Inter' } } }, () => {
            const ctx = new RecorderContext();
            ctx.pushTextStyle({ fontWeight: 700 });
            ctx.pushTextStyle(null);
            ctx.draw(bareText());
            const state = ctx.textState();
            expect(state.fontFamily).toBeUndefined();
            expect(state.fontWeight).toBeUndefined();
        });
    });

    it('hands the very same Graphics2D through when nothing needs filling in', () => {
        const ctx = new RecorderContext();
        const g = new Graphics2D().rect({ width: 10, height: 10 }).fill('red');
        ctx.pushTextStyle({ fontFamily: 'Inter' });
        ctx.draw(g);
        expect(ctx.drawn[0]).toBe(g);
    });

    it('leaves the author\'s Graphics2D untouched when it does rewrite', () => {
        const ctx = new RecorderContext();
        const g = bareText();
        ctx.pushTextStyle({ fontFamily: 'Inter' });
        ctx.draw(g);
        // The submitted instance may be reused for a later pass under a different
        // scope (Text draws one op list for fill, overlay and stroke).
        expect(ctx.drawn[0]).not.toBe(g);
        const original = g.ops().find((op) => op.kind === 'text');
        expect(original && original.kind === 'text' && original.state.fontFamily).toBeUndefined();
    });

    it('carries the group-level modifiers onto the rewritten Graphics2D', () => {
        const ctx = new RecorderContext();
        ctx.pushTextStyle({ fontFamily: 'Inter' });
        ctx.draw(bareText().opacity(0.4).rotation(30, 'topRight'));
        expect(ctx.drawn[0].groupOpacity()).toBe(0.4);
        expect(ctx.drawn[0].groupTransform()).toMatchObject({ rotation: 30, center: 'topRight' });
    });
});

describe('<DefaultTextStyle> over drawn graphics', () => {
    /** A custom node whose whole drawing is one under-specified text op. */
    class RawLabel extends Node2D {
        protected override renderSelf(ctx: RenderContext2D): void {
            ctx.draw(bareText());
        }
    }

    function render(root: Node2D): RecorderContext {
        root.attach(attachScope());
        root.layout({ x: 0, y: 0, width: 200, height: 100 }, scope);
        const ctx = new RecorderContext();
        ctx.execute(() => root.render(ctx));
        return ctx;
    }

    it('reaches a raw Graphics2D drawn by a descendant', () => {
        const ctx = render(new DefaultTextStyle({
            fontFamily: 'Inter',
            fontWeight: 700,
            children: [new RawLabel({ width: 100, height: 40 })],
        }));
        expect(ctx.textState()).toMatchObject({ fontFamily: 'Inter', fontWeight: 700 });
    });

    it('closes its scope, so a later sibling of the provider is unaffected', () => {
        const sibling = new RawLabel({ width: 100, height: 40 });
        const root = new Node2D({
            width: 200,
            height: 100,
            children: [
                new DefaultTextStyle({
                    fontFamily: 'Inter',
                    children: [new RawLabel({ width: 100, height: 40 })],
                }),
                sibling,
            ],
        });
        const ctx = render(root);
        expect(ctx.textState(0)).toMatchObject({ fontFamily: 'Inter' });
        expect(ctx.textState(1).fontFamily).toBeUndefined();
    });

    it('agrees with what a Text node under the same provider resolves to', () => {
        const text = new Text({ text: 'Hi' });
        const root = new DefaultTextStyle({
            fontFamily: 'Inter',
            children: [text, new RawLabel({ width: 100, height: 40 })],
        });
        // The node channel binds at assembly; the graphics channel at draw.
        root.attach(attachScope());
        const ctx = render(root);
        expect(text.fontFamily).toBe('Inter');
        expect(ctx.textState(0)).toMatchObject({ fontFamily: 'Inter' });
    });
});

describe('asset discovery sees the inherited family', () => {
    class RawLabel extends Node2D {
        protected override renderSelf(ctx: RenderContext2D): void {
            ctx.draw(bareText());
        }
    }

    /**
     * The same node, declaring the family it will draw with.
     *
     * A raw `Graphics2D.text()` op is the one place a family cannot be read off a
     * prop: it has none, and inherits from the enclosing draw scope. A node that
     * draws one therefore has to say so — which it can, because the scope it will
     * inherit from is the context map it is already bound to.
     *
     * This used to be free: a discovery render context walked the op list and
     * picked the family off the merged op. That bought inference at the cost of
     * making a font undiscoverable until something drew it — which is why nothing
     * could load a font *before* the layout that measured against it. Declaring
     * it is more to write and is knowable a whole phase earlier.
     */
    class DeclaringLabel extends RawLabel {
        override declareAssets(assets: AssetScope): void {
            const style = this.useContext(TextStyleToken);
            if (style.fontFamily) assets.font(style.fontFamily, style.fontWeight);
        }
    }

    it('declares the font a drawn op will inherit, so it actually loads', () => {
        const manifest: AssetManifest = { image: {}, video: {}, audio: {}, font: {} };
        const root = new DefaultTextStyle({
            fontFamily: 'Inter',
            fontWeight: 700,
            children: [new DeclaringLabel({ width: 100, height: 40 })],
        });
        root.attach(attachScope());
        root.layout({ x: 0, y: 0, width: 200, height: 100 }, scope);

        const declaration = new AssetDeclaration(new ManifestAssetCatalog(manifest));
        declareTree(root, declaration);

        expect(declaration.declarations.get('Inter')).toMatchObject({
            type: 'font', family: 'Inter', weight: 700,
        });
    });
});

describe('a variant on a drawn op', () => {
    it('resolves the named preset onto an op that states nothing', () => {
        withTheme({ typography: { caption: { fontFamily: 'Lora', fontSize: 30 } } }, () => {
            const ctx = new RecorderContext();
            ctx.draw(new Graphics2D().text({ text: 'Hi', variant: 'caption' }));
            expect(ctx.textState()).toMatchObject({ fontFamily: 'Lora', fontSize: 30 });
        });
    });

    it('works with no scope open at all', () => {
        // The whole reason the walk is no longer gated on the ambient style: an
        // op naming a variant has something to inherit in an empty scope.
        withTheme({ typography: { caption: { fontFamily: 'Lora' } } }, () => {
            const ctx = new RecorderContext();
            ctx.draw(new Graphics2D().text({ text: 'Hi', variant: 'caption' }));
            expect(ctx.textState().fontFamily).toBe('Lora');
        });
    });

    it('beats the enclosing scope but loses to the op itself', () => {
        withTheme({ typography: { caption: { fontFamily: 'Lora', fontSize: 30 } } }, () => {
            const ctx = new RecorderContext();
            ctx.pushTextStyle({ fontFamily: 'Inter', fontWeight: 700 });
            ctx.draw(new Graphics2D().text({ text: 'Hi', variant: 'caption', fontSize: 64 }));
            const state = ctx.textState();
            expect(state.fontFamily).toBe('Lora');   // variant over scope
            expect(state.fontSize).toBe(64);          // op over variant
            expect(state.fontWeight).toBe(700);       // scope where neither said
        });
    });

    it('ignores a name nothing is registered under', () => {
        // A renamed preset should lose the styling, not fail to draw.
        withTheme({ typography: { caption: { fontFamily: 'Lora' } } }, () => {
            const ctx = new RecorderContext();
            ctx.pushTextStyle({ fontFamily: 'Inter' });
            ctx.draw(new Graphics2D().text({ text: 'Hi', variant: 'gone' }));
            expect(ctx.textState().fontFamily).toBe('Inter');
        });
    });

    it('keeps the op list identity when the variant resolves to nothing', () => {
        const ctx = new RecorderContext();
        const g = new Graphics2D().rect({ width: 10, height: 10 }).fill('red');
        ctx.draw(g);
        expect(ctx.drawn[0]).toBe(g);
    });
});

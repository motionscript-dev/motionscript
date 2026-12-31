import { afterEach, describe, expect, it, vi } from "vitest";
import { ManifestAssetCatalog } from "@/assets/catalog";
import type { LoaderFn } from "@/assets/record";
import { AssetDeclaration } from "@/assets/scope";
import { component2d } from "@/components/factory/component2d";
import { component3d } from "@/components/factory/component3d";
import { Types } from "@/components/factory/types";
import type { Node2D } from "@/components/trees/2d/node2d";
import { Data, collectionOf } from "@/data/source";
import { EngineData, type DataAnswers } from "@/data/store";
import type { DecodePolicy, StorageAdapter } from "@/platform/storage-adapter";
import { ContextMap } from "@/util/context";
import { getPropertyMeta } from "@/attributes/properties/decorator";

const FILES: Record<string, string> = { "sales.csv": "region,total\nNorth,42\nSouth,8", "plates.json": '{"plates":3}' };
const storage = (policy: DecodePolicy = "interactive") => ({
    getDecodePolicy: () => policy,
    loadFile: async (src: string) => {
        if (!(src in FILES)) throw new Error(`"${src}" is not in the project`);
        return new TextEncoder().encode(FILES[src]).buffer;
    },
}) as unknown as StorageAdapter;

function session(answers?: DataAnswers) {
    const engine = new EngineData(answers);
    const catalog = new ManifestAssetCatalog({ image: {}, video: {}, audio: {}, font: {} }, engine);
    const attach = <N>(node: N): N => ((node as Node2D).attach({ assets: catalog, context: ContextMap.EMPTY, time: 0 }), node);
    const declared = (node: unknown) => {
        const scope = new AssetDeclaration(catalog);
        (node as Node2D).declareAssets(scope);
        return scope.declarations;
    };
    const load = async (node: unknown, policy?: DecodePolicy) => {
        const issues: string[] = [];
        for (const decl of declared(node).values()) {
            if (decl.type === "loader") await (decl.load as LoaderFn)(storage(policy), (issue) => issues.push(issue.message));
        }
        return issues;
    };
    return { attach, declared, load, engine };
}

const Regions = Data.collection<{ name: string }>({
    key: "test/regions",
    url: "https://files.test/geo/v1/{id}.json",
    index: "index",
    list: (index: { codes: string[] }) => index.codes.map((code) => ({ id: `countries/${code}`, name: code, value: code })),
    credit: "Natural Earth",
    read: (file, id) => ({ name: `${file.name} (${id})` }),
});
const FR = async (id: string) => (id === "countries/FR" ? '{"name":"France"}' : id === "index" ? { codes: ["FR"] } : null);

const seen: unknown[] = [];
const Card = component2d({
    key: "dataCard",
    state: { country: Types.text("FR", { from: Regions }) },
    data: (s) => ({ outline: Regions.item(`countries/${s.country}`), plates: Data.json<{ plates: number }>("plates.json") }),
    render: (ctx) => { seen.push([ctx.data.outline.name, ctx.data.plates.plates]); },
});
const probe = (node: unknown) => { seen.length = 0; (node as { _probeRender(): void })._probeRender(); return seen[0]; };

afterEach(() => vi.unstubAllGlobals());

describe("a component's data", () => {
    it("is declared, loaded, and handed to a render that never runs without it", async () => {
        const { attach, declared, load, engine } = session({ "test/regions": FR });
        const card = attach(new Card({}));
        expect([...declared(card).values()].map((decl) => (decl as { gate: string }).gate)).toEqual(["render", "render"]);
        expect(probe(card)).toBeUndefined();
        expect(await load(card)).toEqual([]);
        expect(probe(card)).toEqual(["France (countries/FR)", 3]);
        expect(engine.credits).toEqual(["Natural Earth"]);
    });

    it("follows the setting it is named by", async () => {
        const { attach, declared } = session();
        expect([...declared(attach(new Card({ country: "DE" }))).keys()][0]).toBe("data:test/regions/countries/DE");
    });

    it("stops an export when it is not there, and tells a preview", async () => {
        const { attach, load } = session({ "test/regions": [FR, "https://none.test/{id}.json"] });
        vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
        const card = attach(new Card({ country: "ZZ" }));
        expect(await load(card)).toEqual(['Data could not be loaded: "countries/ZZ" is not in test/regions']);
        expect(probe(card)).toBeUndefined();
        await expect(load(card, "exact")).rejects.toThrow(/"countries\/ZZ" is not in test\/regions/);
    });

    it("asks again for one that failed", async () => {
        let up = false;
        const { attach, load } = session({ "test/regions": async (id) => { if (!up) throw new Error("offline"); return FR(id); } });
        vi.stubGlobal("fetch", async () => { throw new Error("offline"); });
        const card = attach(new Card({}));
        expect(await load(card)).toEqual(['Data could not be loaded: test/regions, "countries/FR": offline']);
        up = true;
        expect(await load(card)).toEqual([]);
        expect(probe(card)).toEqual(["France (countries/FR)", 3]);
    });

    it("reads one the app has replaced again, once told to forget it", async () => {
        let name = "Before";
        const engine = new EngineData({ "test/regions": async () => ({ name }) });
        expect(await engine.read("test/regions", "MINE")).toEqual({ name: "Before (MINE)" });
        name = "After";
        expect(await engine.read("test/regions", "MINE")).toEqual({ name: "Before (MINE)" });
        engine.forget("test/regions", "MINE");
        expect(await engine.read("test/regions", "MINE")).toEqual({ name: "After (MINE)" });
    });

    it("may fall back to another item, or go without", async () => {
        const { engine } = session({ "test/regions": FR });
        vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
        await expect(engine.load(Regions.item("states/FR", { or: "countries/FR" }))).resolves.toEqual({ name: "France (countries/FR)" });
        await expect(engine.load(Regions.item("states/FR", { optional: true }))).resolves.toBeNull();
    });

    it("draws a 3D component only once it is there", async () => {
        const drawn: unknown[] = [];
        const Rock = component3d({ key: "dataRock", data: { p: Data.json<{ plates: number }>("plates.json") }, render: (ctx) => { if (!ctx.declaring) drawn.push(ctx.data.p.plates); } });
        const { attach, load } = session();
        const rock = attach(new Rock({})) as unknown as { _rendersCamera(): boolean };
        rock._rendersCamera();
        expect(drawn).toEqual([]);
        await load(rock);
        rock._rendersCamera();
        expect(drawn).toEqual([3]);
    });
});

describe("a collection", () => {
    it("lets nothing but a name into its address", async () => {
        const { engine } = session();
        const asked = vi.fn();
        vi.stubGlobal("fetch", asked);
        for (const id of ["a?b=1", "../x", "a//b", "http://evil.test", "a b", ""]) await expect(engine.load(Regions.item(id))).rejects.toThrow(/not the name of an item/);
        expect(asked).not.toHaveBeenCalled();
        expect(() => Data.collection({ key: "test/two", url: "https://a.test/{id}/{id}" })).toThrow(/one "\{id\}"/);
        expect(() => Data.collection({ key: "test", url: "https://a.test/{id}" })).toThrow(/<kit>\/<name>/);
    });

    it("lists what a picker offers, and is named on the setting it fills", async () => {
        const { engine } = session({ "test/regions": FR });
        expect(await engine.items("test/regions")).toEqual([{ id: "countries/FR", name: "FR", value: "FR" }]);
        expect(getPropertyMeta(new Card({})).find((meta) => meta.key === "country")?.editor).toMatchObject({ kind: "text", from: "test/regions" });
        expect(collectionOf("test/regions")).toBe(Regions);
    });

    it("is fetched once from its own address, whichever engine asks", async () => {
        const Once = Data.collection({ key: "test/once", url: "https://files.test/{id}.json" });
        const fetches = vi.fn(async () => new Response('{"a":1}'));
        vi.stubGlobal("fetch", fetches);
        const [a, b] = await Promise.all([session().engine.load(Once.item("x")), session().engine.load(Once.item("x"))]);
        expect(a).toBe(b);
        expect(fetches).toHaveBeenCalledExactlyOnceWith("https://files.test/x.json");
    });
});

describe("an app's answers", () => {
    it("end at `null`: the collection's own address is not asked", async () => {
        const fetched = vi.fn();
        vi.stubGlobal("fetch", fetched);
        const data = new EngineData({ "test/regions": [() => null, null] });
        expect(await data.read("test/regions", "countries/ZZ")).toBeNull();
        expect(fetched).not.toHaveBeenCalled();
    });

    it("are asked in order, one for every collection last, then the collection's own address", async () => {
        const fetched = vi.fn(async (_url: string) => new Response("null", { status: 404 }));
        vi.stubGlobal("fetch", fetched);
        const asked: string[] = [];
        const say = (name: string) => (id: string) => (asked.push(`${name} ${id}`), null);
        const data = new EngineData({ "test/regions": [say("own")], "*": say("any") });
        expect(await data.read("test/regions", "countries/ZZ")).toBeNull();
        expect(asked).toEqual(["own countries/ZZ", "any test/regions/countries/ZZ"]);
        expect(fetched).toHaveBeenCalledTimes(1);
        fetched.mockClear();
        await new EngineData({ "*": "https://my.site/{id}.json" }).read("test/regions", "countries/ZZ");
        expect(fetched.mock.calls).toEqual([["https://my.site/test/regions/countries/ZZ.json"]]);
    });
});

describe("a data setting", () => {
    let rows: readonly unknown[] = [];
    const Bars = component2d({
        key: "dataBars",
        state: { sales: Types.data({ region: "text", total: "number" }) },
        render: (_ctx, s) => { rows = s.sales; const total: number | undefined = s.sales[0]?.total; void total; },
    });
    const read = (node: unknown) => { (node as { _probeRender(): void })._probeRender(); return rows; };

    it("reads values written in the scene at once, loading nothing", () => {
        const { attach, declared } = session();
        const bars = attach(new Bars({ sales: [{ region: "North", total: 42 }] }));
        expect(declared(bars).size).toBe(0);
        expect(read(bars)).toEqual([{ region: "North", total: 42 }]);
        expect(read(bars)).toBe(rows);
    });

    it("reads a file's rows before layout, empty until then", async () => {
        const { attach, declared, load } = session();
        const bars = attach(new Bars({ sales: Data.file("sales.csv") }));
        expect([...declared(bars).values()]).toMatchObject([{ gate: "layout" }]);
        expect(read(bars)).toEqual([]);
        expect(await load(bars)).toEqual([]);
        expect(read(bars)).toEqual([{ region: "North", total: 42 }, { region: "South", total: 8 }]);
    });

    it("says which column a file lacks", async () => {
        const { attach, load } = session();
        FILES["other.csv"] = "Area,total\nN,1";
        expect(await load(attach(new Bars({ sales: { file: "other.csv" } })))).toEqual([expect.stringContaining('no column for "region"; it has "Area", "total"')]);
        expect(await load(attach(new Bars({ sales: Data.file("other.csv", { region: "Area" }) })))).toEqual([]);
        expect(rows).toBeDefined();
    });

    it("moves its numbers under a tween", () => {
        const { attach } = session();
        const bars = attach(new Bars({ sales: [{ region: "N", total: 10 }] })) as unknown as Node2D & { to(args: object): { at(t: number): void } };
        const command = bars.to({ data: { sales: [{ region: "N", total: 20 }, { region: "S", total: 4 }] }, duration: 1 });
        command.at(0.5);
        expect(read(bars)).toEqual([{ region: "N", total: 15 }, { region: "S", total: 2 }]);
        command.at(1);
        expect(read(bars)).toEqual([{ region: "N", total: 20 }, { region: "S", total: 4 }]);
    });

    it("refuses what is no data", () => {
        expect(() => new Bars({ sales: "sales.csv" as never })).toThrow(/Data is a file/);
    });
});

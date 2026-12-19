import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { basketConstituentKey } from "@heswell/trading-schemas";
import { createExchangeSimulator } from "../src/engine/ExchangeSimulator";
import { readBasketFile } from "../src/reference/basketFile";
import {
  basketBookRics,
  listBasketDefinitions,
  parseBasketFile,
} from "../src/reference/baskets";
import { ALL_INSTRUMENTS } from "../src/reference/instruments";
import { ManualClock } from "../src/util/clock";
import { createFakeTables } from "./fakeTables";

const NOW = Date.UTC(2026, 11, 15, 9, 0);
const sum = (weights: readonly { weight: number }[]) =>
  weights.reduce((total, c) => total + c.weight, 0);

describe("built-in basket definitions", () => {
  const defs = listBasketDefinitions(ALL_INSTRUMENTS);
  const byId = new Map(defs.map((d) => [d.id, d]));

  test("UK 100, US 100 and HK 80: every equity on the venue", () => {
    expect(defs.map((d) => [d.id, d.name, d.constituents.length])).toEqual([
      ["UK100", "UK 100", 97],
      ["US100", "US 100", 101],
      ["HK80", "HK 80", 80],
    ]);
    expect(byId.get("UK100")).toMatchObject({
      currency: "GBX",
      exchange: "XLON",
      weightSource: "Simulated market value",
    });
    expect(byId.get("HK80")?.currency).toBe("HKD");
  });

  test("weights sum to 1, largest first, by market value", () => {
    for (const d of defs) {
      expect(sum(d.constituents)).toBeCloseTo(1, 12);
      const weights = d.constituents.map((c) => c.weight);
      expect(weights).toEqual([...weights].sort((a, b) => b - a));
      expect(weights.every((w) => w > 0)).toBe(true);
    }
    const uk = byId.get("UK100");
    const value = (ric: string) => {
      const i = ALL_INSTRUMENTS.find((x) => x.ric === ric);
      return (
        (i?.fundamentals?.sharesOutstanding ?? 0) *
        (i?.refPrice ?? 0) *
        (i?.usdPerPriceUnit ?? 0)
      );
    };
    const [a, b] = uk?.constituents ?? [];
    expect(a.weight / b.weight).toBeCloseTo(value(a.ric) / value(b.ric), 9);
  });

  test("a universe without the venue has no such definition", () => {
    const usOnly = ALL_INSTRUMENTS.filter((i) => i.exchange === "XNAS");
    expect(listBasketDefinitions(usOnly).map((d) => d.id)).toEqual(["US100"]);
  });

  test("basketBookRics: constituents once; an unknown id throws", () => {
    const rics = basketBookRics(defs, ["UK100", "UK100"]);
    expect(rics).toHaveLength(97);
    expect(new Set(rics).size).toBe(97);
    expect(() => basketBookRics(defs, ["FTSE"])).toThrow(
      /unknown basket FTSE \(UK100, US100, HK80\)/,
    );
  });
});

describe("basket definitions file", () => {
  test("replaces a built-in definition, adds new ones, scales weights", () => {
    const defs = listBasketDefinitions(ALL_INSTRUMENTS, {
      baskets: [
        {
          id: "UK100",
          name: "FTSE 100",
          constituents: [
            { ric: "AZN.L", weight: 8 },
            { ric: "HSBA.L", weight: 6 },
            { ric: "BP.L", weight: 6 },
          ],
        },
        {
          id: "BANKS",
          constituents: [
            { ric: "BARC.L", weight: 1 },
            { ric: "LLOY.L", weight: 3 },
          ],
        },
      ],
    });
    expect(defs.map((d) => d.id)).toEqual(["UK100", "US100", "HK80", "BANKS"]);
    const uk = defs[0];
    expect(uk.name).toBe("FTSE 100");
    expect(uk.weightSource).toBe("File");
    expect(uk.constituents).toEqual([
      { ric: "AZN.L", weight: 0.4 },
      { ric: "BP.L", weight: 0.3 },
      { ric: "HSBA.L", weight: 0.3 },
    ]);
    expect(sum(uk.constituents)).toBeCloseTo(1, 12);
    expect(defs[3]).toMatchObject({
      name: "BANKS",
      currency: "GBX",
      constituents: [
        { ric: "LLOY.L", weight: 0.75 },
        { ric: "BARC.L", weight: 0.25 },
      ],
    });
  });

  test("every problem is reported at once", () => {
    let message = "";
    try {
      parseBasketFile(
        {
          baskets: [
            {
              id: "BAD",
              constituents: [
                { ric: "NOPE.L", weight: 1 },
                { ric: "VOD.L", weight: 0 },
                { ric: "BP.L", weight: 1 },
                { ric: "BP.L", weight: 1 },
                { ric: "AAPL.OQ", weight: 1 },
              ],
            },
            { id: "BAD", constituents: [{ ric: "BP.L", weight: 1 }] },
            { id: "", constituents: [] },
          ],
        },
        ALL_INSTRUMENTS,
      );
    } catch (err) {
      message = (err as Error).message;
    }
    for (const problem of [
      "BAD: unknown ric NOPE.L",
      "BAD: VOD.L weight must be a positive number",
      "BAD: BP.L is listed twice",
      "BAD mixes currencies (GBX, USD)",
      "basket BAD is defined twice",
      "basket #3 has no id",
      "#3 has no constituents",
    ])
      expect(message).toContain(problem);
  });

  test("a file that is not { baskets: [...] } is refused", () => {
    expect(() => parseBasketFile({} as never, ALL_INSTRUMENTS)).toThrow(
      /expected \{ baskets/,
    );
  });

  test("readBasketFile: empty path, missing file, bad JSON, good file", () => {
    expect(readBasketFile("")).toBeUndefined();
    const dir = mkdtempSync(join(tmpdir(), "baskets-"));
    expect(() => readBasketFile("missing.json", dir)).toThrow(
      /cannot read .*missing\.json/,
    );
    writeFileSync(join(dir, "bad.json"), "{ nope");
    expect(() => readBasketFile("bad.json", dir)).toThrow(/not valid JSON/);
    const spec = { baskets: [{ id: "X", constituents: [] }] };
    writeFileSync(join(dir, "good.json"), JSON.stringify(spec));
    expect(readBasketFile("good.json", dir)).toEqual(spec);
  });
});

describe("ExchangeSimulator with basket books", () => {
  const sim = (config = {}) =>
    createExchangeSimulator({
      clock: new ManualClock(NOW).now,
      config: { activeInstruments: 5, ...config },
    });

  test("no basket books unless configured", () => {
    expect(sim().books).toHaveLength(5);
  });

  test("every UK 100 constituent gets a book, after the others", () => {
    const plain = sim().books.map((b) => b.ric);
    const s = sim({ basketBooks: "UK100" });
    const rics = s.books.map((b) => b.ric);
    // the active set keeps its place (and its random streams)
    expect(rics.slice(0, 5)).toEqual(plain);
    const uk = s.basketDefinitions.find((d) => d.id === "UK100");
    for (const c of uk?.constituents ?? [])
      expect(s.isSimulated(c.ric)).toBe(true);
    expect(new Set(rics).size).toBe(rics.length);
    expect(s.isSimulated("AAPL.OQ")).toBe(plain.includes("AAPL.OQ"));
  });

  test("an unknown basket in basketBooks stops start-up", () => {
    expect(() => sim({ basketBooks: "UK100,FTSE" })).toThrow(
      /unknown basket FTSE/,
    );
  });

  test("a file definition can be given books", () => {
    const s = createExchangeSimulator({
      clock: new ManualClock(NOW).now,
      config: { activeInstruments: 1, basketBooks: "PAIR" },
      basketFile: {
        baskets: [
          {
            id: "PAIR",
            constituents: [
              { ric: "BARC.L", weight: 1 },
              { ric: "LLOY.L", weight: 1 },
            ],
          },
        ],
      },
    });
    expect(s.isSimulated("BARC.L")).toBe(true);
    expect(s.isSimulated("LLOY.L")).toBe(true);
    expect(s.books).toHaveLength(3);
  });

  test("publishes basketDefinitions and basketConstituents at attach", () => {
    const s = sim({ basketBooks: "UK100" });
    const tables = createFakeTables();
    s.attachTables(tables);
    expect(tables.basketDefinitions.all()).toEqual([
      {
        basketId: "UK100",
        name: "UK 100",
        currency: "GBX",
        exchange: "XLON",
        constituentCount: 97,
        weightSource: "Simulated market value",
        liveBooks: true,
      },
      expect.objectContaining({ basketId: "US100", liveBooks: false }),
      expect.objectContaining({ basketId: "HK80", constituentCount: 80 }),
    ]);
    expect(tables.basketConstituents.rowCount).toBe(97 + 101 + 80);
    const uk = s.basketDefinitions[0];
    const top = uk.constituents[0];
    expect(
      tables.basketConstituents.get(basketConstituentKey("UK100", top.ric)),
    ).toEqual({
      key: `UK100|${top.ric}`,
      basketId: "UK100",
      ric: top.ric,
      weight: top.weight,
      rank: 1,
    });
  });
});

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { api } from "../web/src/data";
import { transactionsCsv } from "../web/src/settings";
import { eq } from "drizzle-orm";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/app";
import { resolveAuthToken } from "../src/auth";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/db";
import { accounts, exchangeRates, fixedAssets, journalEntries, postings } from "../src/db/schema";
import { seedDefaultAccounts } from "../src/engine/seed";
import { cny, postJournalEntry } from "../src/engine/ledger";

let db: ReturnType<typeof openDatabase>, app: ReturnType<typeof createApp>;
const date = "2026-05-10",
  query = "?currency=USD&date=" + date;
const expense = {
  entryDate: date,
  description: "Lunch",
  type: "EXPENSE",
  paymentAccountId: "usd",
  expenseAccountId: "expense-01",
  amountMinor: 101,
};
const post = (path: string, body: unknown, method = "POST") =>
  app.request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
beforeEach(() => {
  db = openDatabase(":memory:");
  seedDefaultAccounts(db);
  app = createApp(db);
});
afterEach(() => db.$client.close());

describe("dated FX integration", () => {
  let restoreFetch: () => void;
  let requests: number, status: number;
  beforeEach(() => {
    requests = 0;
    status = 200;
    const feed = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
      requests++;
      const url = new URL(String(input));
      const rates = { USD: 1/7.125, THB: 5, JPY: 20 };
      if (url.href === (process.env.FX_FEED_URL ?? "https://open.er-api.com/v6/latest/CNY"))
        return Response.json({ result: "success", base_code: "CNY", rates: { CNY: 1, USD: 0.125 } });
      if (url.origin !== "https://api.frankfurter.dev" || !["/v1/" + date, "/v1/2026-05-09"].includes(url.pathname) ||
          url.search !== "?base=CNY") return new Response(null, { status: 400 });
      return Response.json({ date: status === 409 ? "2099-01-01" : "2026-05-08", base: status === 422 ? "USD" : "CNY", rates },
        { status: status === 503 ? 503 : 200 });
    }, { preconnect: fetch.preconnect }));
    restoreFetch = () => feed.mockRestore();
    for (const currency of ["USD", "THB"])
      db.insert(accounts)
        .values({
          id: currency.toLowerCase(),
          name: currency,
          rootType: "ASSET",
          subtype: "CHECKING",
          currency,
          includeInLiquid: true,
        })
        .run();
  });
  afterEach(() => restoreFetch());
  test("current UTC date uses the live feed and a backdated entry uses the dated fixing", async () => {
    const today = new Date().toISOString().slice(0, 10);
    expect((await (await app.request("/api/fx/rate?currency=USD&date=" + today)).json()).rate).toBe(8);
    expect((await (await app.request("/api/fx/rate" + query)).json()).rate).toBe(7.125);
  });
  test("keyless feed inverts and caches the complete table for the requested date", async () => {
    expect(await (await app.request("/api/fx/rate" + query)).json()).toEqual({
      currency: "USD",
      date,
      rate: 7.125,
      source: "live",
    });
    expect(await (await app.request("/api/fx/rate" + query)).json()).toEqual({
      currency: "USD",
      date,
      rate: 7.125,
      source: "cache",
    });
    expect(await (await app.request("/api/fx/rate?currency=CNY&date=" + date)).json()).toEqual({
      currency: "CNY",
      date,
      rate: 1,
      source: "base",
    });
    expect((await (await app.request("/api/fx/rate?currency=THB&date=" + date)).json()).source).toBe("cache");
    expect(requests).toBe(1);
    expect(db.select().from(exchangeRates).all()).toHaveLength(4);
    await app.request("/api/fx/rate?currency=THB&date=2026-05-09");
    expect(requests).toBe(2);
  });
  test("simultaneous cold lookups share one feed request and preserve pre-existing quotes", async () => {
    db.insert(exchangeRates).values({date, fromCurrency:"THB",toCurrency:"CNY",rate:.19}).run();
    const responses = await Promise.all([app.request("/api/fx/rate" + query), app.request("/api/fx/rate?currency=JPY&date=" + date)]);
    expect(responses.map(r => r.status)).toEqual([200,200]);
    expect((await (await app.request("/api/fx/rate?currency=THB&date="+date)).json()).rate).toBe(.19);
    expect(requests).toBe(1);
  });
  test("foreign intents lock the quote, reuse the cache and resolve both transfer legs", async () => {
    expect((await post("/api/intents", expense)).status).toBe(201);
    expect(
      (
        await post("/api/intents", {
          ...expense,
          type: "TRANSFER",
          paymentAccountId: undefined,
          expenseAccountId: undefined,
          fromAccountId: "usd",
          toAccountId: "thb",
        })
      ).status,
    ).toBe(201);
    expect(requests).toBe(1);
    const rows = db.select().from(postings).where(eq(postings.accountId, "usd")).all();
    expect(rows.map((p) => [p.origAmount, p.baseAmount, p.fxRate])).toEqual([
      [-101, -720, 7.125],
      [-101, -720, 7.125],
    ]);
    const dest = db.select().from(postings).where(eq(postings.accountId, "thb")).get()!;
    expect([dest.origAmount, dest.baseAmount, dest.fxRate]).toEqual([3600, 720, 0.2]);
  });
  test("missing quotes, malformed feeds and outages fail without posting", async () => {
    for (const failure of [503, 422, 409]) {
      status = failure;
      expect((await post("/api/intents", expense)).status).toBe(503);
      expect(db.select().from(exchangeRates).all()).toHaveLength(0);
    }
    status = 200;
    expect((await app.request("/api/fx/rate?currency=XXX&date=" + date)).status).toBe(404);
    expect((await app.request("/api/fx/rate?currency=XXX&date=" + date)).status).toBe(404);
    expect(requests).toBe(4);
    expect(db.select().from(journalEntries).all()).toHaveLength(0);
  });
  test("global card estimates apply markup once and settlement refreshes reports and signed CNY legs", async () => {
    const response = await post("/api/accounts", {name:"Travel card",subtype:"CREDIT",cardTemplate:"GLOBAL_CNY",fxMarkupBps:150});
    expect(response.status).toBe(201);
    const card = await response.json();
    const {entryId} = await (await post("/api/intents",{...expense, paymentAccountId:card.id,
      amountMinor:undefined, spentCurrency:"JPY",spentAmountMinor:101})).json();
    const load = async () => (await app.request("/api/bootstrap?month=2026-05&asOfDate=2026-05-31")).json();
    const before = await load();
    expect(before.entries[0]).toMatchObject({settlementStatus:"ESTIMATED", spentCurrency:"JPY",spentAmountMinor:101});
    expect(before.cashflow.operatingSpend).toBe(513);
    const settle = (actualBaseAmountMinor:number) => post("/api/entries/"+entryId+"/settle",{actualBaseAmountMinor});
    expect((await settle(0)).status).toBe(400);
    expect((await settle(520)).status).toBe(200);
    expect((await settle(530)).status).toBe(400);
    const after = await load();
    expect(after.entries[0].settlementStatus).toBe("SETTLED");
    expect(after.accrual.operatingExpense).toBe(520);
    expect(after.balanceSheet.liquidNetWorth).toBe(-520);
    expect(after.accounts.find((a:{id:string})=>a.id===card.id)).toMatchObject({origBalanceMinor:-520,baseBalanceMinor:-520});
    for(const line of after.entries[0].postings){
      expect(line.origCurrency).toBe("CNY");
      expect(line.baseAmount).toBe(line.accountId===card.id ? -520 : 520);
      expect(line.origAmount).toBe(line.baseAmount);
      expect(line.fxRate).toBe(1);
    }
    const path = "/api/entries/" + entryId;
    const stale = JSON.parse(before.entries[0].sourceIntentJson);
    expect((await post(path, stale, "PUT")).status).toBe(400);
    const edited = { ...JSON.parse(after.entries[0].sourceIntentJson), description: "Corrected" };
    expect(edited.actualBaseAmountMinor).toBe(520);
    expect((await post(path, edited, "PUT")).status).toBe(200);
    const replay = await (await app.request(path)).json();
    expect(replay).toMatchObject({ settlementStatus: "SETTLED", spentCurrency: "JPY", spentAmountMinor: 101, description: "Corrected" });
    expect(replay.postings).toContainEqual(expect.objectContaining({ accountId: card.id, fxRate: 1, baseAmount: -520 }));
    expect((await (await app.request("/api/bootstrap?month=2026-04&asOfDate=2026-05-31")).json()).entries).toEqual([]);
  });
  test("malformed card spends fail before quoting and domestic card spends settle immediately", async () => {
    for (const change of [{spentCurrency:"USD"}, {spentAmountMinor:100}, {spentCurrency:"USD", spentAmountMinor:100, fxRate:7}])
      expect((await post("/api/intents", {...expense,...change,paymentAccountId:"cash"})).status).toBe(400);
    expect((await post("/api/intents", {...expense,spentCurrency:"THB",spentAmountMinor:100})).status).toBe(400);
    const purchase=await post("/api/intents",{...expense,paymentAccountId:"credit",amountMinor:undefined,spentCurrency:"CNY",spentAmountMinor:500});
    expect(purchase.status).toBe(201);
    const {entryId} = await purchase.json();
    expect((await (await app.request("/api/entries/"+entryId)).json()).settlementStatus).toBe("SETTLED");
    expect(requests).toBe(0);
  });
  test("settling an asset reconciles purchase basis and already posted depreciation atomically", async () => {
    const buy = await post("/api/intents", {type:"ASSET_BUY",entryDate:date,description:"Desk", paymentAccountId:"cash",
      spentAmountMinor:10000,spentCurrency:"THB",asset:{name:"Desk",deprMethod:"STRAIGHT_LINE", usefulLifeMonths:3,salvageValueMinor:500}});
    expect(buy.status).toBe(201);
    const {entryId}=await buy.json();
    await post("/api/assets/run-depreciation",{yearMonth:"2026-05"});
    const url="/api/entries/"+entryId+"/settle";
    expect((await post(url,{actualBaseAmountMinor:499})).status).toBe(400);
    expect((await post(url,{actualBaseAmountMinor:2300})).status).toBe(200);
    const snapshot=await (await app.request("/api/bootstrap?month=2026-05&asOfDate=2026-05-31")).json();
    expect(snapshot.assets[0]).toMatchObject({purchasePriceMinor:2300,bookValueMinor:1700});
    expect(snapshot.accrual.depreciation).toBe(600);
    expect(snapshot.balanceSheet.fixedNet).toBe(1700);
    expect(snapshot.cashflow.capex).toBe(-2300);
  });
});

test("SDK client discovers six tools, posts an asset, values it and reads the reports", async () => {
  const http = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
  const client = new Client({ name: "topaz-test", version: "1" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", http.url)));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "topaz_get_reports",
      "topaz_list_accounts",
      "topaz_list_assets",
      "topaz_list_entries",
      "topaz_post_intent",
      "topaz_run_depreciation",
    ]);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = await client.callTool({ name, arguments: args });
      expect(r.isError).not.toBe(true);
      const [content] = r.content as { type: "text"; text: string }[];
      return JSON.parse(content.text);
    };
    expect((await call("topaz_list_accounts")).length).toBe(16);
    const { assetId } = await call("topaz_post_intent", {
      intent: {
        entryDate: date,
        description: "Desk",
        type: "ASSET_BUY",
        paymentAccountId: "cash",
        amountMinor: 10000,
        asset: { name: "Desk", salvageValueMinor: 0, usefulLifeMonths: 10, deprMethod: "STRAIGHT_LINE" },
      },
    });
    const [asset] = await call("topaz_list_assets", { asOfDate: date });
    expect(asset.id).toBe(assetId);
    expect(asset.bookValueMinor).toBe(10000);
    expect(asset.valuation.dailyCost).toBe(45);
    expect(await call("topaz_run_depreciation", { yearMonth: "2026-05" })).toEqual({ entriesPosted: 1 });
    expect((await call("topaz_list_entries")).length).toBe(2);
    for (const [report, key, value] of [
      ["cashflow", "capex", -10000],
      ["accrual", "depreciation", 1000],
    ] as const) {
      expect(
        (await call("topaz_get_reports", { query: { report, fromDate: date, toDate: "2026-05-31" } }))[key],
      ).toBe(value);
    }
    expect(
      (await call("topaz_get_reports", { query: { report: "balance_sheet", asOfDate: "2026-05-31" } })).fixedNet,
    ).toBe(9000);
    expect((await client.callTool({ name: "topaz_post_intent", arguments: { intent: expense } })).isError).toBe(
      true,
    );
  } finally {
    await client.close();
    http.stop(true);
  }
});

test("budget spend measures gross operating outflow even when income exceeds expenses", async () => {
  await post("/api/intents", { ...expense, paymentAccountId: "cash" });
  await post("/api/intents", {
    entryDate: date,
    description: "Pay",
    type: "INCOME",
    amountMinor: 10000,
    receiptAccountId: "cash",
    incomeAccountId: "income",
  });
  const cash = await (await app.request("/api/reports/cashflow?fromDate=" + date + "&toDate=" + date)).json();
  expect(cash.operating).toBe(9899);
  expect(cash.operatingSpend).toBe(101);
});

test("Hono serves the built application, assets, manifest and SPA routes; reserved routes retain their responses", async () => {
  if (!(await Bun.file(new URL("../web/dist/index.html", import.meta.url)).exists())) {
    const built = Bun.spawn(["bun", "run", "build"], {
      cwd: new URL("..", import.meta.url).pathname,
      stdout: "inherit",
      stderr: "inherit",
    });
    expect(await built.exited).toBe(0);
  }
  const index = await app.request("/");
  const html = await index.text();
  expect(index.status).toBe(200);
  expect(html).toContain('<div id="root">');
  expect(await (await app.request("/ledger")).text()).toBe(html);
  expect(await (await app.request("/assets")).text()).toBe(html);
  const js = html.match(/src="(\/assets\/[^"]+\.js)"/)![1];
  expect((await app.request(js)).headers.get("content-type")).toContain("javascript");
  expect((await app.request(js)).headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(index.headers.get("cache-control")).toBeNull();
  const manifest = await (await app.request("/manifest.webmanifest")).json();
  for (const icon of manifest.icons)
    expect((await app.request(icon.src)).headers.get("content-type")).toContain("image/png");
  expect((await app.request("/assets/missing.js")).status).toBe(404);
  expect((await app.request("/api/unknown")).status).toBe(404);
  expect((await app.request("/mcp")).status).toBe(405);
  expect((await app.request("/mcp/missing")).status).toBe(404);
}, 20000);

test("wallet creation is atomic and legacy single accounts keep their defaults", async () => {
  const wallet = {name:"Travel", subtype:"CHECKING",cardTemplate:"MULTI_POCKET",walletGroup:"Travel"};
  expect((await post("/api/accounts",{...wallet,currencies:["THB","THB"]})).status).toBe(400);
  const response=await post("/api/accounts",{...wallet,currencies:["USD","THB"]});
  expect(response.status).toBe(201);
  expect((await response.json()).map((a:{currency:string})=>a.currency)).toEqual(["USD","THB"]);
  expect((await post("/api/accounts",{...wallet,currencies:["JPY"]})).status).toBe(400);
  expect((await post("/api/accounts",{name:"Card",subtype:"CREDIT",currency:"THB",cardTemplate:"GLOBAL_CNY"})).status).toBe(400);
  expect((await (await post("/api/accounts",{name:"Bank",subtype:"CHECKING",currency:"THB"})).json()))
    .toMatchObject({cardTemplate:"SINGLE",walletGroup:null,fxMarkupBps:0});
});

test("account balances use signed original units and locked CNY amounts, including archived and empty accounts", async () => {
  db.insert(accounts).values({ id: "thb", name: "Travel", subtype: "CHECKING", rootType: "ASSET", currency: "THB", includeInLiquid: true }).run();
  expect((await post("/api/intents", { entryDate: date, description: "Travel opening", type: "OPENING", kind: "ACCOUNT",
    accountId: "thb", amountMinor: 1001000, fxRate: 0.20 })).status).toBe(201);
  expect((await post("/api/intents", { ...expense, paymentAccountId: "thb", amountMinor: 271, fxRate: 0.25 })).status).toBe(201);
  db.update(accounts).set({ isArchived: true }).where(eq(accounts.id, "thb")).run();

  const response = await app.request("/api/accounts");
  expect(response.status).toBe(200);
  const rows = await response.json();
  for (const [id, origBalanceMinor, baseBalanceMinor] of [
    ["thb", 1000729, 200132], ["expense-01", 68, 68], ["opening-equity", -200200, -200200], ["cash", 0, 0],
  ]) {
    expect(rows).toContainEqual(expect.objectContaining({ id, origBalanceMinor, baseBalanceMinor }));
  }
  expect(rows).toContainEqual(expect.objectContaining({ id: "thb", isArchived: true }));
  const ledger = await (await app.request("/api/entries?accountId=thb")).json();
  expect(ledger).toHaveLength(2);
  expect(ledger).toContainEqual(expect.objectContaining({ accountOrigAmount: -271, accountBaseAmount: -68 }));
  expect(ledger).toContainEqual(expect.objectContaining({ accountOrigAmount: 1001000, accountBaseAmount: 200200 }));
});

test("account ledger filters and orders entries, sums repeated legs and includes every counterposting", async () => {
  const first = await post("/api/intents", { ...expense, paymentAccountId: "cash" });
  const { entryId } = await first.json();
  const split = postJournalEntry(db, {
    entryDate: "2026-05-12", description: "Split expense", intentType: "EXPENSE", cashflowType: "OPERATING", sourceIntentJson: "{}",
    postings: [cny("cash", -200), cny("cash", -100), cny("expense-01", 125), cny("expense-02", 175)],
  });
  expect((await post("/api/intents", { ...expense, paymentAccountId: "credit" })).status).toBe(201);
  const response = await app.request("/api/entries?accountId=cash");
  expect(response.status).toBe(200);
  const ledger = await response.json();
  expect(ledger.map((entry: { id: string }) => entry.id)).toEqual([split.id, entryId]);
  expect(ledger[0]).toMatchObject({ accountOrigAmount: -300, accountBaseAmount: -300 });
  expect(ledger[0].postings.map((p: { accountId: string }) => p.accountId).sort()).toEqual(["cash", "cash", "expense-01", "expense-02"]);
  expect(ledger[1]).toMatchObject({ accountOrigAmount: -101, accountBaseAmount: -101 });
  expect(await (await app.request("/api/entries?accountId=saving")).json()).toEqual([]);
  expect((await app.request("/api/entries?accountId=unknown")).status).toBe(404);
  expect((await app.request("/api/entries?accountId=")).status).toBe(400);
  expect(await (await app.request("/api/entries")).json()).toHaveLength(3);
});

test("account edits trim names and protect ledger-managed accounts and wallet card settings", async () => {
  const patch = (id: string, change: object) => post("/api/accounts/" + id, change, "PATCH");
  const create = (name: string) => post("/api/accounts", { name, subtype: "CREDIT", currency: "CNY" });
  expect((await create("  ")).status).toBe(400);
  const card = await (await create("  Card  ")).json();
  expect(card.name).toBe("Card");
  expect((await patch(card.id, { name: " " })).status).toBe(400);
  expect(await (await patch(card.id, { name: "  Travel  ", cardTemplate: "GLOBAL_CNY", fxMarkupBps: 150 })).json())
    .toMatchObject({ name: "Travel", cardTemplate: "GLOBAL_CNY", fxMarkupBps: 150 });
  expect((await patch(card.id, { fxMarkupBps: -1 })).status).toBe(400);
  expect((await patch(card.id, { fxMarkupBps: 1.5 })).status).toBe(400);
  expect((await patch(card.id, { isArchived: true })).status).toBe(200);

  const [pocket] = await (await post("/api/accounts", { name: "Pocket", walletGroup: "Group",
    subtype: "CHECKING", currencies: ["CNY"], cardTemplate: "MULTI_POCKET" })).json();
  for (const id of [pocket.id, "investment", "expense-01"]) {
    for (const change of [{ cardTemplate: "SINGLE" }, { cardTemplate: "GLOBAL_CNY" }, { fxMarkupBps: 0 }])
      expect((await patch(id, change)).status).toBe(400);
    expect((await patch(id, { name: "Renamed" })).status).toBe(200);
  }
  const buy = await post("/api/intents", { type: "ASSET_BUY", entryDate: date, description: "Desk",
    paymentAccountId: "cash", amountMinor: 10000,
    asset: { name: "Desk", deprMethod: "STRAIGHT_LINE", usefulLifeMonths: 3, salvageValueMinor: 100 } });
  expect(buy.status).toBe(201);
  const [asset] = await (await app.request("/api/assets")).json();
  for (const id of ["opening-equity", "depreciation-exp", "disposal-pnl", "unrealized-pnl", asset.origAccountId, asset.deprAccountId])
    expect((await patch(id, { isArchived: true })).status).toBe(400);
});

test("future depreciation and zero account openings fail before posting", async () => {
  const future = new Date();
  future.setUTCDate(1);
  future.setUTCMonth(future.getUTCMonth() + 1);
  const response = await post("/api/assets/run-depreciation", { yearMonth: future.toISOString().slice(0, 7) });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "Cannot post depreciation for a future month" });
  const opening = { entryDate: date, description: "Opening", type: "OPENING", kind: "ACCOUNT", accountId: "cash" };
  expect((await post("/api/intents", { ...opening, amountMinor: 0 })).status).toBe(400);
  expect(db.select().from(journalEntries).all()).toHaveLength(0);
  expect((await post("/api/intents", { ...opening, amountMinor: -100 })).status).toBe(201);
});

test("CSV escapes formula prefixes and exports posting amounts, and JSON preserves all five tables", async () => {
  const quote = { date, fromCurrency: "USD", toCurrency: "CNY", rate: 7 };
  db.insert(exchangeRates).values(quote).run();
  for (const prefix of ["=", "+", "-", "@", "\t", "\r"]) {
    expect((await post("/api/intents", { ...expense, description: prefix + 'a,"b"', paymentAccountId: "cash" })).status).toBe(201);
  }
  expect((await post("/api/intents", { type: "ASSET_BUY", entryDate: date, description: "Desk",
    paymentAccountId: "cash", amountMinor: 10000,
    asset: { name: "Desk", deprMethod: "STRAIGHT_LINE", usefulLifeMonths: 3, salvageValueMinor: 0 } })).status).toBe(201);
  const entries = await (await app.request("/api/entries")).json();
  const csv = transactionsCsv(entries);
  for (const prefix of ["=", "+", "-", "@", "\t", "\r"])
    expect(csv).toContain(`"'${prefix}a,""b""","1.01"`);
  const snapshot = await (await app.request("/api/export")).json();
  expect(snapshot.fxRates).toEqual([quote]);
  expect(snapshot.assets).toHaveLength(1);
  expect(snapshot.entries).toHaveLength(7);
  expect(snapshot.accounts).toEqual(db.select().from(accounts).all());
  expect(snapshot.postings).toEqual(db.select().from(postings).all());
  expect(snapshot.postings).toHaveLength(14);
  for (const entry of entries) {
    expect(entry.postings).toHaveLength(2);
    for (const line of entry.postings) expect(snapshot.postings).toContainEqual(line);
  }
  const restored = openDatabase(":memory:");
  try {
    restored.transaction(tx => {
      tx.insert(accounts).values(snapshot.accounts).run();
      tx.insert(journalEntries).values(snapshot.entries).run();
      tx.insert(postings).values(snapshot.postings).run();
      tx.insert(fixedAssets).values(snapshot.assets).run();
      tx.insert(exchangeRates).values(snapshot.fxRates).run();
    });
    const { exportedAt, ...restoredData } = await (await createApp(restored).request("/api/export")).json();
    expect({ ...restoredData, exportedAt: snapshot.exportedAt }).toEqual(snapshot);
  } finally {
    restored.$client.close();
  }
});

test("browser API supports POST shorthand, explicit JSON requests and bodyless DELETE", async () => {
  const proxy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(
    async (path: RequestInfo | URL, options?: RequestInit) => app.request(String(path), options),
    { preconnect: fetch.preconnect },
  ));
  try {
    const input = { ...expense, paymentAccountId: "cash" };
    const { entryId } = await api<{ entryId: string }>("intents", input);
    const path = "entries/" + entryId;
    await api(path, { method: "PUT", body: { ...input, description: "Edited" } });
    expect(await api(path, { method: "GET" })).toMatchObject({ description: "Edited" });
    await api("accounts/cash", { method: "PATCH", body: { name: "Updated cash" } });
    expect(await api("accounts")).toContainEqual(expect.objectContaining({ name: "Updated cash" }));
    expect(await api(path, { method: "DELETE" })).toBeUndefined();
    expect(await api("entries")).toEqual([]);
    await api("intents", { body: input });
    expect(await api("entries")).toHaveLength(1);
  } finally {
    proxy.mockRestore();
  }
});

test("auth defaults to enabled, supports bearer and session cookies, and can be disabled", async () => {
  const dir = mkdtempSync(join(tmpdir(), "topaz-auth-"));
  try {
    const dbPath = join(dir, "ledger.sqlite");
    const first = resolveAuthToken(dbPath, {});
    expect(first.source).toBe("generated");
    expect(first.token?.length).toBeGreaterThan(20);
    expect(resolveAuthToken(dbPath, {})).toMatchObject({ source: "file", token: first.token });
    expect(resolveAuthToken(dbPath, { TOPAZ_AUTH_TOKEN: "custom-secret" })).toEqual({ source: "env", token: "custom-secret" });
    expect(resolveAuthToken(dbPath, { TOPAZ_DISABLE_AUTH: "true" })).toEqual({ source: "disabled" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const protectedApp = createApp(db, { authToken: "topaz-secret" });
  expect((await protectedApp.request("/healthz")).status).toBe(200);
  expect(await (await protectedApp.request("/api/auth/status")).json()).toEqual({ authEnabled: true, authenticated: false });
  expect((await protectedApp.request("/api/accounts")).status).toBe(401);
  expect((await protectedApp.request("/mcp", { method: "POST" })).status).toBe(401);
  expect((await protectedApp.request("/api/accounts", { headers: { Authorization: "Bearer wrong" } })).status).toBe(401);
  expect((await protectedApp.request("/api/accounts", { headers: { Authorization: "Bearer topaz-secret" } })).status).toBe(200);

  const badLogin = await protectedApp.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: "wrong" }),
  });
  expect(badLogin.status).toBe(401);

  const login = await protectedApp.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: "topaz-secret" }),
  });
  expect(login.status).toBe(200);
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  expect(cookie).toContain("topaz_session=");
  expect((await protectedApp.request("/api/accounts", { headers: { cookie: cookie! } })).status).toBe(200);
  expect(await (await protectedApp.request("/api/auth/status", { headers: { cookie: cookie! } })).json()).toEqual({
    authEnabled: true,
    authenticated: true,
  });

  const logout = await protectedApp.request("/api/auth/logout", { method: "POST", headers: { cookie: cookie! } });
  expect(logout.status).toBe(200);
  expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
});

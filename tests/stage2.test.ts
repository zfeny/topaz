import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { api, entryTotalMinor, type Bootstrap } from "../web/src/data";
import { pendingDepreciation } from "../web/src/statistics";
import { transactionsCsv } from "../web/src/settings";
import { eq } from "drizzle-orm";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/app";
import { resolveAuthToken } from "../src/auth";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/db";
import { accounts, exchangeRates, fixedAssets, journalEntries, postings } from "../src/db/schema";
import { ledgerDate } from "../src/engine/domain";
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
      if (url.origin !== "https://api.frankfurter.dev" || !["/v1/" + date, "/v1/2026-05-09", "/v1/2026-04-30"].includes(url.pathname) ||
          url.search !== "?base=CNY") return new Response(null, { status: 400 });
      const fixing = url.pathname === "/v1/2026-04-30" ? "2026-04-30" : "2026-05-08";
      return Response.json({ date: status === 409 ? "2099-01-01" : fixing, base: status === 422 ? "USD" : "CNY", rates },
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
  test("the first hours of May in UTC+7 use the local FX cutoff and allow month-start depreciation once the month begins", async () => {
    const prior = process.env.TOPAZ_TZ_OFFSET_HOURS;
    setSystemTime(new Date("2026-04-29T20:00:00Z"));
    try {
      process.env.TOPAZ_TZ_OFFSET_HOURS = "0";
      expect(ledgerDate()).toBe("2026-04-29");
      expect((await post("/api/assets/run-depreciation", { yearMonth: "2026-04" })).status).toBe(200);
      expect((await post("/api/assets/run-depreciation", { yearMonth: "2026-05" })).status).toBe(400);
      process.env.TOPAZ_TZ_OFFSET_HOURS = "7";
      expect(ledgerDate()).toBe("2026-04-30");
      expect((await post("/api/assets/run-depreciation", { yearMonth: "2026-04" })).status).toBe(200);
      expect((await post("/api/assets/run-depreciation", { yearMonth: "2026-05" })).status).toBe(400);
      setSystemTime(new Date("2026-04-30T20:00:00Z"));
      expect(ledgerDate()).toBe("2026-05-01");
      expect((await post("/api/assets/run-depreciation", { yearMonth: "2026-05" })).status).toBe(200);
      expect((await post("/api/assets/run-depreciation", { yearMonth: "2026-06" })).status).toBe(400);
      const rate = async (day: string) => (await (await app.request("/api/fx/rate?currency=USD&date=" + day)).json()).rate;
      expect(await rate("2026-05-01")).toBe(8);
      expect(await rate("2026-04-30")).toBe(7.125);
    } finally {
      setSystemTime();
      if (prior === undefined) delete process.env.TOPAZ_TZ_OFFSET_HOURS;
      else process.env.TOPAZ_TZ_OFFSET_HOURS = prior;
    }
  });

  test("MCP resolves uncached preview rates with SQLite writes disabled", async () => {
    db.$client.exec("PRAGMA query_only = ON");
    const response = await app.request("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
        name: "topaz_post_intent", arguments: { intent: expense, dryRun: true, confirm: true },
      } }),
    });
    const { result } = await response.json();
    expect(JSON.parse(result.content[0].text)).toMatchObject({ posted: false, estimatedBaseMinor: 720 });
    expect(requests).toBe(1);
    expect(db.select().from(exchangeRates).all()).toHaveLength(0);
    expect(db.select().from(journalEntries).all()).toHaveLength(0);
  });

  test("manual FX on both transfer legs bypasses an unavailable feed", async () => {
    status = 503;
    const transfer = { type: "TRANSFER", fromAccountId: "usd", toAccountId: "thb",
      entryDate: date, description: "Manual rates", amountMinor: 100, fxRate: 7, toFxRate: 0.2 };
    expect((await post("/api/intents", transfer)).status).toBe(201);
    expect(requests).toBe(0);
    expect(db.select().from(postings).where(eq(postings.accountId, "thb")).get())
      .toMatchObject({ origAmount: 3500, baseAmount: 700, fxRate: 0.2 });
  });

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

test("SDK client discovers seven tools, posts an asset, values it and reads the reports", async () => {
  const http = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
  const client = new Client({ name: "topaz-test", version: "1" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", http.url)));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "topaz_get_goals_overview",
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
    expect((await call("topaz_list_accounts")).length).toBe(17);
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
    db.$client.exec("PRAGMA query_only = ON");
    const plan = await call("topaz_run_depreciation", { yearMonth: "2026-05", dryRun: true });
    expect(plan.entriesPosted).toBe(0);
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]).toMatchObject({ entryDate: date, intentType: "DEPRECIATION",
      postings: [cny("depreciation-exp", 1000), cny(asset.deprAccountId, -1000)] });
    expect(db.select().from(fixedAssets).get()!.lastDeprMonth).toBeNull();
    db.$client.exec("PRAGMA query_only = OFF");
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
    // dryRun previews without writing even when confirm=true
    const preview = await call("topaz_post_intent", {
      intent: { ...expense, paymentAccountId: "cash", amountMinor: 5000 },
      dryRun: true,
      confirm: true,
    });
    expect(preview.posted).toBe(false);
    expect(preview.dryRun).toBe(true);
    expect(preview.requiresConfirm).toBe(false);
    expect(preview.estimatedBaseMinor).toBe(5000);
    expect((await call("topaz_list_entries")).length).toBe(2);

    // High-value intent requires explicit confirm=true
    const largeIntent = { ...expense, paymentAccountId: "cash", amountMinor: 150000, description: "Laptop repair" };
    const blocked = await call("topaz_post_intent", { intent: largeIntent });
    expect(blocked.posted).toBe(false);
    expect(blocked.requiresConfirm).toBe(true);
    expect(blocked.reason).toBe("amount_threshold");
    expect((await call("topaz_list_entries")).length).toBe(2);

    const confirmed = await call("topaz_post_intent", { intent: largeIntent, confirm: true, confirmToken: blocked.confirmToken });
    expect(confirmed.entryId).toBeTruthy();
    expect((await call("topaz_list_entries")).length).toBe(3);

    // Structural intent (OPENING) requires confirm even for small amount
    const openingIntent = {
      entryDate: date,
      description: "Cash opening",
      type: "OPENING" as const,
      kind: "ACCOUNT" as const,
      accountId: "cash",
      amountMinor: 500,
    };
    const blockedOpening = await call("topaz_post_intent", { intent: openingIntent });
    expect(blockedOpening.posted).toBe(false);
    expect(blockedOpening.requiresConfirm).toBe(true);
    expect(blockedOpening.reason).toBe("structural_intent");
    expect((await call("topaz_list_entries")).length).toBe(3);
    for (let i = 0; i < 50; i++) {
      postJournalEntry(db, { entryDate: "2026-05-11", description: "Sample", intentType: "EXPENSE",
        sourceIntentJson: "{}", cashflowType: "OPERATING", postings: [cny("cash", -1), cny("expense-01", 1)] });
    }
    expect(await call("topaz_list_entries")).toHaveLength(50);
    expect(await call("topaz_list_entries", { offset: 50 })).toHaveLength(3);
    expect(await call("topaz_list_entries", { fromDate: date, toDate: date, accountId: "cash", limit: 1 }))
      .toMatchObject([{ entryDate: date }]);
    expect((await client.callTool({ name: "topaz_list_entries", arguments: { limit: 201 } })).isError).toBe(true);
    expect(await (await app.request("/api/entries")).json()).toHaveLength(53);
    expect(await (await app.request("/api/entries?accountId=cash")).json()).toHaveLength(52);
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
    ["thb", 1000729, 200146], ["expense-01", 68, 68], ["fx-pnl", -14, -14], ["opening-equity", -200200, -200200], ["cash", 0, 0],
  ]) {
    expect(rows).toContainEqual(expect.objectContaining({ id, origBalanceMinor, baseBalanceMinor }));
  }
  expect(rows).toContainEqual(expect.objectContaining({ id: "thb", isArchived: true }));
  const ledger = await (await app.request("/api/entries?accountId=thb")).json();
  expect(ledger).toHaveLength(2);
  expect(ledger).toContainEqual(expect.objectContaining({ accountOrigAmount: -271, accountBaseAmount: -54 }));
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
  const page = async (params: string) => (await app.request("/api/entries?accountId=cash&" + params)).json();
  expect(await page("limit=1")).toEqual([ledger[0]]);
  expect(await page("offset=1")).toEqual([ledger[1]]);
  expect(await page("fromDate=2026-05-12&toDate=2026-05-12&limit=1")).toEqual([ledger[0]]);
  expect(await page("toDate=" + date)).toEqual([ledger[1]]);
  expect(await page("fromDate=2026-05-13")).toEqual([]);
  for (const params of ["limit=0", "limit=201", "limit=1.5", "offset=-1", "offset=", "fromDate=2026-02-30",
    "fromDate=2026-05-15&toDate=2026-05-14"]) {
    expect((await app.request("/api/entries?" + params)).status).toBe(400);
  }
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

test("invalid MCP thresholds fail during app setup", () => {
  const previous = process.env.TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR;
  try {
    for (const raw of ["", "-1", "3.5", "abc", "9007199254740992"]) {
      process.env.TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR = raw;
      expect(() => createApp(db)).toThrow("TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR");
    }
    process.env.TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR = "0";
    expect(() => createApp(db)).not.toThrow();
  } finally {
    if (previous === undefined) delete process.env.TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR;
    else process.env.TOPAZ_MCP_CONFIRM_THRESHOLD_MINOR = previous;
  }
});

test("idle assets accrue in Statistics until the same monthly charge is posted", async () => {
  await post("/api/intents", { type: "ASSET_BUY", entryDate: date, description: "Desk",
    paymentAccountId: "cash", amountMinor: 10000,
    asset: { name: "Desk", deprMethod: "STRAIGHT_LINE", usefulLifeMonths: 10, salvageValueMinor: 0 } });
  db.update(fixedAssets).set({ status: "IDLE" }).run();
  const snapshot = async (): Promise<Bootstrap> =>
    (await app.request("/api/bootstrap?month=2026-05&asOfDate=2026-05-31")).json();
  expect(pendingDepreciation((await snapshot()).assets, "2026-05")).toBe(1000);
  expect(await (await post("/api/assets/run-depreciation", { yearMonth: "2026-05" })).json()).toEqual({ entriesPosted: 1 });
  const after = await snapshot();
  expect(after.accrual.depreciation).toBe(1000);
  expect(pendingDepreciation(after.assets, "2026-05")).toBe(0);
});

test("ledger and CSV use opening net value and foreign disposal receipts even at a loss", async () => {
  const { assetId } = await (await post("/api/intents", { type: "OPENING", kind: "ASSET", entryDate: date,
    description: "Desk", openingMonth: "2026-05", asset: { name: "Desk", purchaseDate: "2026-04-01",
      purchasePriceMinor: 10000, usefulLifeMonths: 10, salvageValueMinor: 0, deprMethod: "STRAIGHT_LINE" } })).json();
  const receipt = await (await post("/api/accounts", { name: "Dollar", subtype: "CASH", currency: "USD" })).json();
  expect((await post("/api/assets/" + assetId + "/dispose", { description: "Sold", entryDate: "2026-06-05",
    proceedsMinor: 500, receiptAccountId: receipt.id, fxRate: 7 })).status).toBe(201);
  const entries: Bootstrap["entries"] = await (await app.request("/api/entries")).json();
  expect(entryTotalMinor(entries.find(e => e.intentType === "OPENING")!)).toBe(8000);
  expect(entryTotalMinor(entries.find(e => e.intentType === "ASSET_DISPOSE")!)).toBe(3500);
  const csv = transactionsCsv(entries);
  expect(csv).toContain('"OPENING","Desk","80.00"');
  expect(csv).toContain('"ASSET_DISPOSE","Sold","35.00"');
});

test("patching includeInLiquid excludes locked savings from liquid net worth while keeping total net worth", async () => {
  const locked = await (await post("/api/accounts", { name: "Housing Fund", subtype: "SAVING", currency: "CNY" })).json();
  const inv = await (await post("/api/accounts", { name: "USD Bond", subtype: "INVESTMENT", currency: "USD" })).json();
  await post("/api/intents", { type: "OPENING", kind: "ACCOUNT", entryDate: date, description: "Fund",
    accountId: locked.id, amountMinor: 50000 });
  const before = await (await app.request("/api/reports/balance-sheet?asOfDate=" + date)).json();
  expect(before.liquid.SAVING).toBe(50000);
  expect(before.liquidNetWorth).toBe(50000);
  expect(before.netWorth).toBe(50000);

  const patched = await post("/api/accounts/" + locked.id, { includeInLiquid: false }, "PATCH");
  expect(patched.status).toBe(200);
  expect((await patched.json()).includeInLiquid).toBe(false);
  expect((await post("/api/accounts/" + inv.id, { includeInLiquid: true }, "PATCH")).status).toBe(400);

  const after = await (await app.request("/api/reports/balance-sheet?asOfDate=" + date)).json();
  expect(after.liquid.SAVING).toBe(0);
  expect(after.liquidNetWorth).toBe(0);
  expect(after.netWorth).toBe(50000);
});

test("excludeFromBudget separates one-off expenses from daily budget while preserving full cashflow and accrual", async () => {
  await post("/api/intents", { type: "INCOME", entryDate: date, description: "Salary",
    receiptAccountId: "cash", incomeAccountId: "income", amountMinor: 200000 });
  const dailyRes = await post("/api/intents", { ...expense, paymentAccountId: "cash", amountMinor: 5000, description: "Lunch" });
  expect(dailyRes.status).toBe(201);
  const { entryId: oneOffId } = await (await post("/api/intents", {
    ...expense, paymentAccountId: "cash", amountMinor: 100000, description: "Family surgery", excludeFromBudget: true,
  })).json();

  const cf = await (await app.request(`/api/reports/cashflow?fromDate=${date}&toDate=${date}`)).json();
  expect(cf.regularSpend).toBe(5000);
  expect(cf.extraordinarySpend).toBe(100000);
  expect(cf.operatingSpend).toBe(105000);
  expect(cf.netCashflow).toBe(95000);

  const acc = await (await app.request(`/api/reports/accrual?fromDate=${date}&toDate=${date}`)).json();
  expect(acc.regularExpense).toBe(5000);
  expect(acc.extraordinaryExpense).toBe(100000);
  expect(acc.operatingExpense).toBe(105000);
  expect(acc.netIncome).toBe(95000);

  // Toggle flag via PATCH /api/entries/:id/budget without touching postings
  const toggled = await post(`/api/entries/${oneOffId}/budget`, { excludeFromBudget: false }, "PATCH");
  expect(toggled.status).toBe(200);
  expect((await toggled.json()).excludeFromBudget).toBe(false);
  const cfAfter = await (await app.request(`/api/reports/cashflow?fromDate=${date}&toDate=${date}`)).json();
  expect(cfAfter.regularSpend).toBe(105000);
  expect(cfAfter.extraordinarySpend).toBe(0);

  // Patching parentId links subcategories to parent categories and rejects cycles
  const child = await (await post("/api/accounts", { name: "Food", subtype: "OPERATING_EXPENSE", currency: "CNY" })).json();
  const linked = await post(`/api/accounts/${child.id}`, { parentId: "expense-01" }, "PATCH");
  expect(linked.status).toBe(200);
  expect((await linked.json()).parentId).toBe("expense-01");
  expect((await post(`/api/accounts/${child.id}`, { parentId: child.id }, "PATCH")).status).toBe(400);
  expect((await post(`/api/accounts/expense-01`, { parentId: child.id }, "PATCH")).status).toBe(400);
});

test("openDatabase creates nested parent directories automatically", () => {
  const dir = mkdtempSync(join(tmpdir(), "topaz-nested-"));
  const nestedPath = join(dir, "a", "b", "ledger.sqlite");
  let nestedDb: ReturnType<typeof openDatabase> | undefined;
  try {
    nestedDb = openDatabase(nestedPath);
    expect(existsSync(nestedPath)).toBe(true);
    seedDefaultAccounts(nestedDb);
    expect(nestedDb.select().from(accounts).all().length).toBeGreaterThan(0);
  } finally {
    nestedDb?.$client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("POST /api/accounts validates ISO-4217 currencies and DELETE /api/accounts/:id enforces safety guards", async () => {
  expect((await post("/api/accounts", { name: "Bogus", subtype: "CASH", currency: "NOT" })).status).toBe(400);
  const usd = await post("/api/accounts", { name: "USD Cash", subtype: "CASH", currency: "USD" });
  expect(usd.status).toBe(201);
  const usdAccount = await usd.json();

  // Unused user-created account can be deleted
  const tempCat = await (await post("/api/accounts", { name: "Temp Cat", subtype: "OPERATING_EXPENSE", currency: "CNY" })).json();
  expect((await app.request(`/api/accounts/${tempCat.id}`, { method: "DELETE" })).status).toBe(204);

  // Account with child cannot be deleted
  const parentCat = await (await post("/api/accounts", { name: "Parent Cat", subtype: "OPERATING_EXPENSE", currency: "CNY" })).json();
  const childCat = await (await post("/api/accounts", { name: "Child Cat", subtype: "OPERATING_EXPENSE", currency: "CNY", parentId: parentCat.id })).json();
  expect((await app.request(`/api/accounts/${parentCat.id}`, { method: "DELETE" })).status).toBe(400);
  expect((await app.request(`/api/accounts/${childCat.id}`, { method: "DELETE" })).status).toBe(204);
  expect((await app.request(`/api/accounts/${parentCat.id}`, { method: "DELETE" })).status).toBe(204);

  // System account cannot be deleted
  expect((await app.request("/api/accounts/opening-equity", { method: "DELETE" })).status).toBe(400);

  // Account with postings cannot be deleted
  db.insert(exchangeRates).values({ date, fromCurrency: "USD", toCurrency: "CNY", rate: 7 }).run();
  expect((await post("/api/intents", {
    type: "EXPENSE",
    entryDate: date,
    description: "Coffee USD",
    paymentAccountId: usdAccount.id,
    expenseAccountId: "expense-01",
    amountMinor: 500,
  })).status).toBe(201);
  expect((await app.request(`/api/accounts/${usdAccount.id}`, { method: "DELETE" })).status).toBe(400);

  // transactionsCsv preserves native foreign currency/amount and includes One-off, Account, and Category columns
  const allAccounts = await (await app.request("/api/accounts")).json();
  const entries = await (await app.request("/api/entries")).json();
  const csv = transactionsCsv(entries, allAccounts);
  expect(csv.split("\n")[0]).toBe("\uFEFFDate,Type,Description,CNY Amount,Foreign Currency,Foreign Amount,Status,One-off,Account,Category");
  expect(csv).toContain('"Coffee USD","35.00","USD","5.00","SETTLED","","USD Cash","Basic"');
});

test("v0.2.1: foreign wallet emptied at different FX rate leaves zero CNY balance and reconciles bridge", async () => {
  const usd = await (await post("/api/accounts", { name: "USD Wallet", subtype: "CHECKING", currency: "USD" })).json();
  expect((await post("/api/intents", {
    type: "OPENING", kind: "ACCOUNT", entryDate: "2026-05-01", description: "Open USD",
    accountId: usd.id, amountMinor: 100000, fxRate: 7.2,
  })).status).toBe(201);
  expect((await post("/api/intents", {
    type: "TRANSFER", entryDate: "2026-05-10", description: "Empty USD to CNY",
    fromAccountId: usd.id, toAccountId: "cash", amountMinor: 100000, fxRate: 6.7,
  })).status).toBe(201);

  const accts = await (await app.request("/api/accounts")).json();
  expect(accts).toContainEqual(expect.objectContaining({ id: usd.id, origBalanceMinor: 0, baseBalanceMinor: 0 }));
  expect(accts).toContainEqual(expect.objectContaining({ id: "cash", baseBalanceMinor: 670000 }));
  expect(accts).toContainEqual(expect.objectContaining({ id: "fx-pnl", baseBalanceMinor: 50000 }));

  const bs = await (await app.request("/api/reports/balance-sheet?asOfDate=2026-05-31")).json();
  expect(bs.netWorth).toBe(670000);
  const pr = await (await app.request("/api/reports/period?fromDate=2026-05-01&toDate=2026-05-31")).json();
  const sum =
    pr.bridge.openingNetWorth +
    pr.bridge.operatingIncome +
    pr.bridge.regularExpense +
    pr.bridge.extraordinaryExpense +
    pr.bridge.investmentRevaluation +
    pr.bridge.realizedFx +
    pr.bridge.depreciation +
    pr.bridge.disposalPnl +
    pr.bridge.openingAdjustments;
  expect(sum).toBe(pr.bridge.closingNetWorth);
  expect(pr.bridge.investmentRevaluation).toBe(0);
  expect(pr.bridge.realizedFx).toBe(-50000);
  expect(pr.bridge.closingNetWorth).toBe(670000);

  // entryTotalMinor does not double-count fx-pnl debit
  const entries: Bootstrap["entries"] = await (await app.request("/api/entries")).json();
  const transfer = entries.find((e) => e.intentType === "TRANSFER")!;
  expect(entryTotalMinor(transfer)).toBe(670000);
});

test("v0.2.1: deleted default category does not resurrect on re-seed", async () => {
  expect((await app.request("/api/accounts/expense-05", { method: "DELETE" })).status).toBe(204);
  seedDefaultAccounts(db);
  const accts = await (await app.request("/api/accounts")).json();
  expect(accts.find((a: { id: string }) => a.id === "expense-05")).toBeUndefined();
});

test("v0.2.1: server-side search finds entries beyond 200-row window", async () => {
  expect((await post("/api/intents", {
    ...expense, entryDate: "2025-01-02", description: "NeedleInHaystackCoffee", paymentAccountId: "cash", amountMinor: 1200,
  })).status).toBe(201);
  for (let i = 0; i < 205; i++) {
    await post("/api/intents", {
      ...expense, entryDate: "2026-05-10", description: `Filler ${i}`, paymentAccountId: "cash", amountMinor: 100,
    });
  }
  const found = await (await app.request("/api/entries?q=NeedleInHaystack")).json();
  expect(found).toHaveLength(1);
  expect(found[0].description).toBe("NeedleInHaystackCoffee");
});

test("v0.2.1: server-side settings persist and JSON export/import restores ledger and settings atomically", async () => {
  const updated = await post("/api/settings", {
    monthlyBudgetMinor: 350000,
    defaultPaymentAccountId: "checking",
    defaultDepreciationMethod: "SYD",
  }, "PATCH");
  expect(updated.status).toBe(200);
  const boot = await (await app.request("/api/bootstrap?month=2026-05&asOfDate=2026-05-31")).json();
  expect(boot.settings).toEqual({
    baseCurrency: "CNY",
    baseCurrencyLocked: false,
    monthlyBudgetMinor: 350000,
    defaultPaymentAccountId: "checking",
    defaultDepreciationMethod: "SYD",
    fxProvider: "EXCHANGERATE_API",
    fxCustomUrl: "",
  });

  await post("/api/intents", { ...expense, paymentAccountId: "cash", description: "Before backup", amountMinor: 4200 });
  const snapshot = await (await app.request("/api/export")).json();
  expect(snapshot.settings.monthlyBudgetMinor).toBe(350000);

  // Mutate ledger and settings after backup
  await post("/api/intents", { ...expense, paymentAccountId: "cash", description: "After backup", amountMinor: 9900 });
  await post("/api/settings", { monthlyBudgetMinor: 100000 }, "PATCH");

  // Import requires confirm=true
  expect((await post("/api/import", { confirm: false, snapshot })).status).toBe(400);
  const restored = await post("/api/import", { confirm: true, snapshot });
  expect(restored.status).toBe(200);

  const entriesAfter = await (await app.request("/api/entries")).json();
  expect(entriesAfter.map((e: { description: string }) => e.description)).toEqual(["Before backup"]);
  const settingsAfter = await (await app.request("/api/settings")).json();
  expect(settingsAfter.monthlyBudgetMinor).toBe(350000);
});

test("v0.2.1: logout revokes session cookie, login rate-limits brute force, DB file is 0600, and MCP honors X-Forwarded-Proto", async () => {
  const protectedApp = createApp(db, { authToken: "secret-token" });
  const login = await protectedApp.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: "secret-token" }),
  });
  expect(login.status).toBe(200);
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  expect((await protectedApp.request("/api/accounts", { headers: { cookie } })).status).toBe(200);

  // Logout bumps server epoch, immediately revoking previously issued cookie
  const logout = await protectedApp.request("/api/auth/logout", { method: "POST", headers: { cookie } });
  expect(logout.status).toBe(200);
  expect((await protectedApp.request("/api/accounts", { headers: { cookie } })).status).toBe(401);

  // Brute-force login rate limit returns 429 after 10 failures
  for (let i = 0; i < 10; i++) {
    const fail = await protectedApp.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.7" },
      body: JSON.stringify({ token: "wrong" }),
    });
    expect(fail.status).toBe(401);
  }
  const limited = await protectedApp.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.7" },
    body: JSON.stringify({ token: "wrong" }),
  });
  expect(limited.status).toBe(429);

  // Reverse-proxy HTTPS Origin passes MCP origin check when X-Forwarded-Proto=https
  const mcpRes = await protectedApp.request("http://127.0.0.1:10412/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer secret-token",
      host: "topaz.example.com",
      origin: "https://topaz.example.com",
      "x-forwarded-proto": "https",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } }),
  });
  expect(mcpRes.status).toBe(200);

  // File-backed SQLite DB enforces 0600 permissions
  const { statSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "topaz-mode-"));
  const dbPath = join(dir, "ledger.sqlite");
  let diskDb: ReturnType<typeof openDatabase> | undefined;
  try {
    diskDb = openDatabase(dbPath);
    expect(statSync(dbPath).mode & 0o777).toBe(0o600);
  } finally {
    diskDb?.$client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.2.1: CSV preserves signed loss/opening debt and One-off flag; Markdown escapes pipes", async () => {
  const { formatPeriodReportMarkdown } = await import("../src/shared/report-markdown");
  const inv = await (await post("/api/accounts", { name: "Fund | A", subtype: "INVESTMENT", currency: "CNY" })).json();
  await post("/api/intents", { type: "OPENING", kind: "ACCOUNT", entryDate: "2026-05-01", description: "Init Fund", accountId: inv.id, amountMinor: 10000 });
  await post("/api/intents", { type: "OPENING", kind: "ACCOUNT", entryDate: "2026-05-01", description: "Init Debt", accountId: "credit", amountMinor: 5000 });
  await post("/api/intents", { type: "INVEST_REVALUE", entryDate: "2026-05-05", description: "Drop", accountId: inv.id, targetMarketValueMinor: 8000 });
  await post("/api/intents", { ...expense, entryDate: "2026-05-06", description: "Pipe | Test", paymentAccountId: "cash", amountMinor: 5000, excludeFromBudget: true });

  const allAccounts = await (await app.request("/api/accounts")).json();
  const entries = await (await app.request("/api/entries")).json();
  const csv = transactionsCsv(entries, allAccounts);
  expect(csv).toContain('"INVEST_REVALUE","Drop","-20.00"');
  expect(csv).toContain('"OPENING","Init Debt","-50.00"');
  expect(csv).toContain('"Pipe | Test","50.00","","","SETTLED","Yes"');

  const pr = await (await app.request("/api/reports/period?fromDate=2026-05-01&toDate=2026-05-31")).json();
  const md = formatPeriodReportMarkdown(pr, {
    locale: "en",
    formatMoney: (m) => `¥${(m / 100).toFixed(2)}`,
    currencyCode: "CNY",
  });
  expect(md).toContain("Pipe \\| Test");
});

test("v0.4.0: OPENING ASSET in current month includes month-start depreciation through current month", async () => {
  const now = new Date();
  const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const todayIso = `${ym}-${String(now.getUTCDate()).padStart(2, "0")}`;
  const res = await post("/api/intents", {
    type: "OPENING",
    kind: "ASSET",
    entryDate: todayIso,
    description: "New Laptop",
    openingMonth: ym,
    asset: {
      name: "New Laptop",
      purchaseDate: `${ym}-01`,
      purchasePriceMinor: 120000,
      usefulLifeMonths: 12,
      salvageValueMinor: 0,
      deprMethod: "STRAIGHT_LINE",
    },
  });
  expect(res.status).toBe(201);
  const { assetId } = await res.json();
  const assets = await (await app.request(`/api/assets?asOfDate=${todayIso}`)).json();
  const laptop = assets.find((a: { id: string }) => a.id === assetId);
  expect(laptop.lastDeprMonth).toBe(ym);
  expect(laptop.bookValueMinor).toBe(110000);
  expect(laptop.valuation.currentNetValue).toBe(110000);
});

test("v0.2.2: editing/deleting/backdating historical foreign entries reconciles realized FX without phantom CNY balance", async () => {
  const { formatPeriodReportMarkdown } = await import("../src/shared/report-markdown");
  const usd = await (await post("/api/accounts", { name: "USD Wallet", subtype: "CHECKING", currency: "USD" })).json();

  // Case 1: Same-day opening + emptying transfer, then edit opening rate 7.20 -> 7.30
  const openRes = await (await post("/api/intents", {
    type: "OPENING", kind: "ACCOUNT", entryDate: "2026-05-10", description: "USD open",
    accountId: usd.id, amountMinor: 100000, fxRate: 7.2,
  })).json();
  expect((await post("/api/intents", {
    type: "TRANSFER", entryDate: "2026-05-10", description: "Exit USD",
    fromAccountId: usd.id, toAccountId: "cash", amountMinor: 100000, fxRate: 6.7,
  })).status).toBe(201);

  expect((await post(`/api/entries/${openRes.entryId}`, {
    type: "OPENING", kind: "ACCOUNT", entryDate: "2026-05-10", description: "USD open",
    accountId: usd.id, amountMinor: 100000, fxRate: 7.3,
  }, "PUT")).status).toBe(200);

  let accts = await (await app.request("/api/accounts")).json();
  expect(accts).toContainEqual(expect.objectContaining({ id: usd.id, origBalanceMinor: 0, baseBalanceMinor: 0 }));
  expect(accts).toContainEqual(expect.objectContaining({ id: "fx-pnl", baseBalanceMinor: 60000 }));
  expect((await (await app.request("/api/reports/balance-sheet?asOfDate=2026-05-31")).json()).netWorth).toBe(670000);

  // Case 2: Move opening a week earlier & edit rate to 7.40
  expect((await post(`/api/entries/${openRes.entryId}`, {
    type: "OPENING", kind: "ACCOUNT", entryDate: "2026-05-03", description: "USD open",
    accountId: usd.id, amountMinor: 100000, fxRate: 7.4,
  }, "PUT")).status).toBe(200);
  accts = await (await app.request("/api/accounts")).json();
  expect(accts).toContainEqual(expect.objectContaining({ id: usd.id, origBalanceMinor: 0, baseBalanceMinor: 0 }));
  expect(accts).toContainEqual(expect.objectContaining({ id: "fx-pnl", baseBalanceMinor: 70000 }));

  // Case 3: Backdated inflow inserted before existing outflow recalculates weighted average cost
  const backdated = await (await post("/api/intents", {
    type: "INCOME", entryDate: "2026-05-05", description: "USD bonus",
    receiptAccountId: usd.id, incomeAccountId: "income", amountMinor: 100000, fxRate: 7.0,
  })).json();
  // Weighted avg of $1000@7.4 + $1000@7.0 = 7.20; outflow $1000@6.70 relieves 7200 -> fx-pnl = 50000, remaining $1000 = 720000
  accts = await (await app.request("/api/accounts")).json();
  expect(accts).toContainEqual(expect.objectContaining({ id: usd.id, origBalanceMinor: 100000, baseBalanceMinor: 720000 }));
  expect(accts).toContainEqual(expect.objectContaining({ id: "fx-pnl", baseBalanceMinor: 50000 }));

  // Case 4: Deleting the backdated inflow restores 7.40 relief & zero phantom balance
  expect((await app.request(`/api/entries/${backdated.entryId}`, { method: "DELETE" })).status).toBe(204);
  accts = await (await app.request("/api/accounts")).json();
  expect(accts).toContainEqual(expect.objectContaining({ id: usd.id, origBalanceMinor: 0, baseBalanceMinor: 0 }));
  expect(accts).toContainEqual(expect.objectContaining({ id: "fx-pnl", baseBalanceMinor: 70000 }));

  // Case 5: Report bridge separates realizedFx from investmentRevaluation
  const pr = await (await app.request("/api/reports/period?fromDate=2026-05-01&toDate=2026-05-31")).json();
  expect(pr.bridge.realizedFx).toBe(-70000);
  expect(pr.bridge.investmentRevaluation).toBe(0);
  const md = formatPeriodReportMarkdown(pr, { locale: "en" });
  expect(md).toContain("| Realized FX gain/loss | -¥700.00 |");
  const mdZh = formatPeriodReportMarkdown(pr, { locale: "zh-CN" });
  expect(mdZh).toContain("| 已实现汇兑损益 | -¥700.00 |");

  // Case 6: Editing opening rate to equal transfer rate removes fx-pnl posting cleanly
  expect((await post(`/api/entries/${openRes.entryId}`, {
    type: "OPENING", kind: "ACCOUNT", entryDate: "2026-05-03", description: "USD open",
    accountId: usd.id, amountMinor: 100000, fxRate: 6.7,
  }, "PUT")).status).toBe(200);
  const entriesAfter: Bootstrap["entries"] = await (await app.request("/api/entries")).json();
  const transfer = entriesAfter.find((e) => e.intentType === "TRANSFER")!;
  expect(transfer.postings.find((p) => p.accountId === "fx-pnl")).toBeUndefined();
  expect(transfer.postings.reduce((s, p) => s + p.baseAmount, 0)).toBe(0);
});

test("v0.2.2: summarizeEntry hides fx-pnl on transfers and signs INVEST_REVALUE and OPENING debt", async () => {
  const { summarizeEntry } = await import("../web/src/ledger");
  const usd = await (await post("/api/accounts", { name: "USD Wallet", subtype: "CHECKING", currency: "USD" })).json();
  await post("/api/intents", {
    type: "OPENING", kind: "ACCOUNT", entryDate: "2026-05-01", description: "Open USD",
    accountId: usd.id, amountMinor: 100000, fxRate: 7.2,
  });
  await post("/api/intents", {
    type: "TRANSFER", entryDate: "2026-05-02", description: "Exit USD",
    fromAccountId: usd.id, toAccountId: "cash", amountMinor: 100000, fxRate: 6.7,
  });
  await post("/api/intents", {
    type: "OPENING", kind: "ACCOUNT", entryDate: "2026-05-01", description: "Card payable",
    accountId: "credit", amountMinor: 45012,
  });
  await post("/api/intents", {
    type: "OPENING", kind: "ACCOUNT", entryDate: "2026-05-01", description: "Init Inv",
    accountId: "investment", amountMinor: 100000,
  });
  await post("/api/intents", {
    type: "INVEST_REVALUE", entryDate: "2026-05-03", description: "Stock loss",
    accountId: "investment", targetMarketValueMinor: 85066,
  });
  await post("/api/intents", {
    type: "INVEST_REVALUE", entryDate: "2026-05-04", description: "Stock gain",
    accountId: "investment", targetMarketValueMinor: 100000,
  });

  const allAccounts: Bootstrap["accounts"] = await (await app.request("/api/accounts")).json();
  const byId = new Map(allAccounts.map((a) => [a.id, a]));
  const entries: Bootstrap["entries"] = await (await app.request("/api/entries")).json();
  const summarize = (desc: string) =>
    summarizeEntry(entries.find((e) => e.description === desc)!, byId, (a) => a.name, (k) => k);

  expect(summarize("Exit USD")).toEqual({ category: "Transfer", account: "USD Wallet → Cash", tone: "neutral", sign: "" });
  expect(summarize("Stock loss")).toEqual({ category: "Investment update", account: "Investment", tone: "expense", sign: "-" });
  expect(summarize("Stock gain")).toEqual({ category: "Investment update", account: "Investment", tone: "income", sign: "+" });
  expect(summarize("Card payable")).toEqual({ category: "Opening balance", account: "Credit", tone: "neutral", sign: "-" });
  expect(summarize("Open USD")).toEqual({ category: "Opening balance", account: "USD Wallet", tone: "neutral", sign: "" });
});

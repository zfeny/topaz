import { version } from "../package.json";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import type { DB } from "./db";
import { processDepreciation } from "./engine/depreciation";
import { ledgerDate } from "./engine/domain";
import { guardedIntent, postGuarded } from "./guard";
import { getAccrualReport, getBalanceSheet, getCashflowReport, getPeriodReport } from "./engine/reports";
import { getFireSummary } from "./engine/fire";
import { listGoals } from "./engine/goals";
import { date, entryFilters, entryLimit, entryOffset, month } from "./inputs";
import { listAccounts, listAssets, listEntries } from "./queries";

const result = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
export async function handleMcp(db: DB, request: Request, thresholdMinor: number) {
  if (request.method !== "POST")
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32000, message: "Use POST for stateless MCP" } },
      { status: 405, headers: { Allow: "POST" } },
    );
  const origin = request.headers.get("Origin");
  if (origin) {
    const reqUrl = new URL(request.url);
    const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
    const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || request.headers.get("host")?.trim();
    const expectedOrigin =
      forwardedProto && forwardedHost
        ? `${forwardedProto}://${forwardedHost}`
        : forwardedProto
          ? `${forwardedProto}://${reqUrl.host}`
          : reqUrl.origin;
    if (origin !== reqUrl.origin && origin !== expectedOrigin) {
      return new Response("Untrusted origin", { status: 403 });
    }
  }
  const server = new McpServer({ name: "topaz", version });
  server.registerTool("topaz_list_accounts", { description: "List account IDs, currencies and roles." }, () =>
    result(listAccounts(db)),
  );
  server.registerTool(
    "topaz_post_intent",
    {
      description:
        "Record a transaction in integer minor units. Set dryRun=true to preview. Structural intents always need confirmation; an enabled threshold also guards large amounts and manual FX. When requiresConfirm, obtain user approval and send the identical intent with confirm=true and the returned single-use confirmToken within five minutes.",
      inputSchema: guardedIntent,
    },
    async input => {
      const outcome = await postGuarded(db, input, thresholdMinor);
      return result(outcome.posted ? outcome.entry : outcome);
    },
  );
  server.registerTool(
    "topaz_list_entries",
    {
      description: "List journal entries newest first, optionally by account and inclusive date range. Default 50, maximum 200. Advance offset to page.",
      inputSchema: { ...entryFilters, limit: entryLimit.default(50), offset: entryOffset.optional() },
    },
    opts => result(listEntries(db, opts)),
  );
  server.registerTool(
    "topaz_list_assets",
    {
      description: "List assets with daily valuations as of the specified date.",
      inputSchema: { asOfDate: date },
    },
    ({ asOfDate }) => result(listAssets(db, asOfDate)),
  );
  server.registerTool(
    "topaz_get_reports",
    {
      description: "Read a dated ledger report in base-currency minor units. Use report='period' for a complete financial statement with reconciled net worth bridge, monthly series, categories, and balance sheet comparison.",
      inputSchema: {
        query: z.discriminatedUnion("report", [
          z.strictObject({ report: z.literal("cashflow"), fromDate: date, toDate: date }),
          z.strictObject({ report: z.literal("accrual"), fromDate: date, toDate: date }),
          z.strictObject({ report: z.literal("balance_sheet"), asOfDate: date }),
          z.strictObject({ report: z.literal("period"), fromDate: date, toDate: date }),
        ]),
      },
    },
    ({ query }) => {
      if (query.report === "balance_sheet") return result(getBalanceSheet(db, query.asOfDate));
      if (query.report === "period") return result(getPeriodReport(db, query.fromDate, query.toDate));
      const report = query.report === "accrual" ? getAccrualReport : getCashflowReport;
      return result(report(db, query.fromDate, query.toDate));
    },
  );
  server.registerTool(
    "topaz_get_goals_overview",
    {
      description:
        "Read retirement/FIRE milestones (FI capital, passive coverage, projected date) and active sinking-fund goals as of the specified date (defaults to today).",
      inputSchema: { asOfDate: date.optional() },
    },
    ({ asOfDate }) => {
      const targetDate = asOfDate ?? ledgerDate();
      return result({ fire: getFireSummary(db, targetDate), goals: listGoals(db, targetDate) });
    },
  );
  server.registerTool(
    "topaz_run_depreciation",
    {
      description: "Post missing monthly depreciation through the specified month. Use dryRun to preview the entries without writing.",
      inputSchema: z.strictObject({ yearMonth: month, dryRun: z.boolean().optional() }),
    },
    ({ yearMonth, dryRun }) => result(processDepreciation(db, yearMonth, dryRun)),
  );
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}

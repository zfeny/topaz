import { version } from "../package.json";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import type { DB } from "./db";
import { runMonthlyDepreciation } from "./engine/depreciation";
import { prepareIntent } from "./engine/fx";
import { postIntent } from "./engine/intents";
import { getAccrualReport, getBalanceSheet, getCashflowReport } from "./engine/reports";
import { date, intentSchema, month } from "./inputs";
import { listAccounts, listAssets, listEntries } from "./queries";

const result = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
export async function handleMcp(db: DB, request: Request) {
  if (request.method !== "POST")
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32000, message: "Use POST for stateless MCP" } },
      { status: 405, headers: { Allow: "POST" } },
    );
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) return new Response("Untrusted origin", { status: 403 });
  const server = new McpServer({ name: "topaz", version });
  server.registerTool("topaz_list_accounts", { description: "List account IDs, currencies and roles." }, () =>
    result(listAccounts(db)),
  );
  server.registerTool(
    "topaz_post_intent",
    {
      description: "Record a transaction. Amounts are integer minor units. Missing FX rates use the dated quote.",
      inputSchema: { intent: intentSchema },
    },
    async ({ intent }) => {
      await prepareIntent(db, intent);
      return result(postIntent(db, intent));
    },
  );
  server.registerTool("topaz_list_entries", { description: "List dated journal entries." }, () =>
    result(listEntries(db)),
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
      description: "Read a dated CNY report in minor units.",
      inputSchema: {
        query: z.discriminatedUnion("report", [
          z.strictObject({ report: z.literal("cashflow"), fromDate: date, toDate: date }),
          z.strictObject({ report: z.literal("accrual"), fromDate: date, toDate: date }),
          z.strictObject({ report: z.literal("balance_sheet"), asOfDate: date }),
        ]),
      },
    },
    ({ query }) => {
      if (query.report === "balance_sheet") return result(getBalanceSheet(db, query.asOfDate));
      const report = query.report === "accrual" ? getAccrualReport : getCashflowReport;
      return result(report(db, query.fromDate, query.toDate));
    },
  );
  server.registerTool(
    "topaz_run_depreciation",
    {
      description: "Post missing monthly depreciation through the specified month.",
      inputSchema: { yearMonth: month },
    },
    ({ yearMonth }) => result({ entriesPosted: runMonthlyDepreciation(db, yearMonth) }),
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

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createApp } from "./app";
import { resolveAuthToken } from "./auth";
import { openDatabase } from "./db";
import { runMonthlyDepreciation } from "./engine/depreciation";
import { ledgerDate } from "./engine/domain";
import { seedMinimalAccounts } from "./engine/seed";
import { processDueSubscriptions } from "./engine/subscriptions";

function currentMonth() {
  return ledgerDate().slice(0, 7);
}

const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 10412);

let appHandler: ((req: Request) => Response | Promise<Response>) | null = null;
let server: ReturnType<typeof Bun.serve>;
try {
  server = Bun.serve({
    hostname: host,
    port,
    fetch(req) {
      if (!appHandler) return new Response("Topaz is starting…", { status: 503 });
      return appHandler(req);
    },
  });
} catch (err) {
  const code = (err as { code?: string })?.code;
  if (code === "EADDRINUSE") {
    console.error(`[topaz] Port ${port} is already in use on ${host}. Stop the existing process or set PORT to another port.`);
    process.exit(1);
  }
  console.error(`[topaz] Failed to listen on http://${host}:${port}:`, err instanceof Error ? err.message : String(err));
  process.exit(1);
}

const initialMonth = currentMonth();
const dbPath = process.env.TOPAZ_DB || "topaz.sqlite";
const db = openDatabase(dbPath);
const auth = resolveAuthToken(dbPath);
if (auth.source === "disabled") {
  console.warn("[topaz] Auth disabled via TOPAZ_DISABLE_AUTH. Ensure an external gateway protects this origin.");
} else if (auth.source === "generated") {
  console.log(`[topaz] Auth enabled. Generated access token saved to ${auth.tokenFile}`);
  console.log(`[topaz] First-run access token: ${auth.token}`);
} else if (auth.source === "file") {
  console.log(`[topaz] Auth enabled using access token from ${auth.tokenFile}`);
} else {
  console.log("[topaz] Auth enabled via TOPAZ_AUTH_TOKEN");
}
if (!existsSync(resolve(import.meta.dir, "../web/dist/index.html"))) {
  console.warn("[topaz] Warning: web/dist/index.html not found. Run `bun run build` before serving the web UI.");
}
const enableMcp = !["0", "false", "no", "off"].includes((process.env.TOPAZ_ENABLE_MCP || "true").trim().toLowerCase());
if (!enableMcp) {
  console.log("[topaz] MCP endpoint disabled via TOPAZ_ENABLE_MCP");
}
const app = createApp(db, { authToken: auth.token, enableMcp });
seedMinimalAccounts(db);
runMonthlyDepreciation(db, initialMonth);
void processDueSubscriptions(db, ledgerDate()).catch((err) => {
  console.error("Startup due subscription processing failed:", err);
});
appHandler = app.fetch;

const deprTimer = setInterval(() => {
  try {
    runMonthlyDepreciation(db, currentMonth());
  } catch (err) {
    console.error("Scheduled monthly depreciation failed:", err);
  }
  void processDueSubscriptions(db, ledgerDate()).catch((err) => {
    console.error("Scheduled due subscription processing failed:", err);
  });
}, 6 * 3600_000);
console.log(`[topaz] Listening on http://${host}:${port}`);

let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`[topaz] Received ${signal}, shutting down…`);
  clearInterval(deprTimer);
  server.stop(true);
  try {
    db.$client.close();
  } catch { /* ignore */ }
  process.exit(0);
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

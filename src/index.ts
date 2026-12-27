import { createApp } from "./app";
import { resolveAuthToken } from "./auth";
import { openDatabase } from "./db";
import { runMonthlyDepreciation } from "./engine/depreciation";
import { ledgerDate, monthNumber, monthText } from "./engine/domain";
import { seed } from "./engine/seed";

function previousMonth() {
  return monthText(monthNumber(ledgerDate().slice(0, 7)) - 1);
}

const initialMonth = previousMonth();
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
const app = createApp(db, { authToken: auth.token });
seed(db);
runMonthlyDepreciation(db, initialMonth);
const deprTimer = setInterval(() => {
  try {
    runMonthlyDepreciation(db, previousMonth());
  } catch (err) {
    console.error("Scheduled monthly depreciation failed:", err);
  }
}, 6 * 3600_000);
const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 10412);
const server = Bun.serve({ hostname: host, port, fetch: app.fetch });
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

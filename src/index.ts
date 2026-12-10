import { createApp } from "./app";
import { resolveAuthToken } from "./auth";
import { openDatabase } from "./db";
import { runMonthlyDepreciation } from "./engine/depreciation";
import { seed } from "./engine/seed";

const offset = process.env.TOPAZ_TZ_OFFSET_HOURS ?? "0";
const offsetHours = Number(offset);
if (!offset.trim() || !Number.isFinite(offsetHours) || Math.abs(offsetHours) > 14) {
  throw new Error("TOPAZ_TZ_OFFSET_HOURS must be a number between -14 and 14");
}

function previousMonth(now = new Date()) {
  const localIso = new Date(now.getTime() + offsetHours * 3600_000).toISOString().slice(0, 7);
  const [y, m] = localIso.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

const dbPath = process.env.TOPAZ_DB || "topaz.sqlite";
const db = openDatabase(dbPath);
const auth = resolveAuthToken(dbPath);
if (auth.source === "disabled") {
  console.warn("[topaz] Auth disabled via TOPAZ_DISABLE_AUTH. Ensure an external gateway protects this origin.");
} else if (auth.source === "generated") {
  console.log(`[topaz] Auth enabled. Generated access token saved to ${auth.tokenFile}: ${auth.token}`);
} else if (auth.source === "file") {
  console.log(`[topaz] Auth enabled using access token from ${auth.tokenFile}`);
} else {
  console.log("[topaz] Auth enabled via TOPAZ_AUTH_TOKEN");
}
seed(db);
runMonthlyDepreciation(db, previousMonth());
setInterval(() => {
  try {
    runMonthlyDepreciation(db, previousMonth());
  } catch (err) {
    console.error("Scheduled monthly depreciation failed:", err);
  }
}, 6 * 3600_000);
Bun.serve({ hostname: "127.0.0.1", port: Number(process.env.PORT || 10412), fetch: createApp(db, { authToken: auth.token }).fetch });

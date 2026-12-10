import { createApp } from "./app";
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

const db = openDatabase(process.env.TOPAZ_DB || "topaz.sqlite");
seed(db);
runMonthlyDepreciation(db, previousMonth());
setInterval(() => {
  try {
    runMonthlyDepreciation(db, previousMonth());
  } catch (err) {
    console.error("Scheduled monthly depreciation failed:", err);
  }
}, 6 * 3600_000);
Bun.serve({ hostname: "127.0.0.1", port: Number(process.env.PORT || 10412), fetch: createApp(db).fetch });

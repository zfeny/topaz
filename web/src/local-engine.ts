import initSqlJs, { type Database as SqlJsDatabase, type SqlJsStatic } from "sql.js";
import { drizzle } from "drizzle-orm/sql-js";
import { Hono } from "hono";
import { attachApiErrorHandler, registerApiRoutes } from "../../src/api";
import { migrateSqlJs } from "../../src/db/migrations";
import type { DB } from "../../src/db/types";
import { seedDemoLedger } from "../../src/demo-seed";
import { processDueSubscriptions } from "../../src/engine/subscriptions";
import { processDepreciation } from "../../src/engine/depreciation";
import { ledgerDate, monthNumber, monthText } from "../../src/engine/domain";
import { seedMinimalAccounts } from "../../src/engine/seed";
import { listAccounts } from "../../src/queries";
import {
  syncLedger,
  type LocalSyncState,
  type SyncDriver,
  type SyncResult,
  type SyncStrategy,
} from "../../src/sync/protocol";
import { createTopazServerDriver, type TopazServerConfig } from "../../src/sync/server";
import { createWebDavDriver, type WebDavConfig } from "../../src/sync/webdav";
import { BUILD_MODE } from "./runtime";

type EngineInstance = {
  SQL: SqlJsStatic;
  rawDb: SqlJsDatabase;
  db: DB;
  app: Hono;
};

let enginePromise: Promise<EngineInstance> | null = null;
let writeQueue: Promise<void> = Promise.resolve();

const SQLITE_HEADER = "SQLite format 3\0";
const CAPACITOR_DB_FILE = "topaz.sqlite";
const CAPACITOR_DB_TMP = "topaz.sqlite.tmp";
const IDB_NAME = "topaz-local-sqlite";
const IDB_STORE = "files";
const IDB_KEY = "topaz.sqlite";

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) {
        req.result.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Failed to open IndexedDB"));
  });
}

async function readIdbBytes(): Promise<Uint8Array | null> {
  if (typeof indexedDB === "undefined") return null;
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readonly");
    const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
    req.onsuccess = () => {
      const val = req.result;
      db.close();
      if (val instanceof Uint8Array) resolve(val);
      else if (val instanceof ArrayBuffer) resolve(new Uint8Array(val));
      else resolve(null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error ?? new Error("Failed to read IndexedDB"));
    };
  });
}

async function writeIdbBytes(bytes: Uint8Array): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put(bytes, IDB_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error("Failed to write IndexedDB"));
    };
  });
}

async function loadPersistedBytes(): Promise<Uint8Array | null> {
  if (BUILD_MODE === "demo") return null;
  try {
    const { Capacitor } = await import("@capacitor/core");
    if (Capacitor.isNativePlatform()) {
      const { Filesystem, Directory } = await import("@capacitor/filesystem");
      // Fast zero-Base64 binary read via Capacitor's WebViewLocalServer (/_capacitor_file_/...)
      try {
        const { uri } = await Filesystem.getUri({
          path: CAPACITOR_DB_FILE,
          directory: Directory.Data,
        });
        const fileUrl = Capacitor.convertFileSrc(uri);
        const res = await fetch(fileUrl, { cache: "no-store" });
        if (res.status === 404) return null;
        if (res.ok) {
          const buf = await res.arrayBuffer();
          if (buf.byteLength >= 100) {
            return new Uint8Array(buf);
          }
        }
      } catch {
        // Fall back to Filesystem.readFile below
      }
      try {
        const res = await Filesystem.readFile({
          path: CAPACITOR_DB_FILE,
          directory: Directory.Data,
        });
        if (typeof res.data === "string" && res.data.length > 0) {
          return base64ToBytes(res.data);
        }
      } catch {
        return null;
      }
      return null;
    }
  } catch {
    // Fall back to IndexedDB outside native runtime
  }
  return readIdbBytes();
}

async function persistBytes(bytes: Uint8Array): Promise<void> {
  if (BUILD_MODE === "demo") return;
  try {
    const { Capacitor } = await import("@capacitor/core");
    if (Capacitor.isNativePlatform()) {
      const { Filesystem, Directory } = await import("@capacitor/filesystem");
      const data = bytesToBase64(bytes);
      await Filesystem.writeFile({
        path: CAPACITOR_DB_TMP,
        data,
        directory: Directory.Data,
      });
      await Filesystem.rename({
        from: CAPACITOR_DB_TMP,
        to: CAPACITOR_DB_FILE,
        directory: Directory.Data,
        toDirectory: Directory.Data,
      });
      return;
    }
  } catch {
    // Fall back to IndexedDB outside native runtime
  }
  await writeIdbBytes(bytes);
}

function buildHonoApp(db: DB): Hono {
  const app = new Hono();
  attachApiErrorHandler(app);
  app.get("/api/auth/status", (c) => c.json({ authEnabled: false, authenticated: true }));
  registerApiRoutes(app, db);
  return app;
}

function catchUpCompletedDepreciation(rawDb: SqlJsDatabase, db: DB): number {
  try {
    const active = rawDb.exec(`SELECT 1 FROM fixed_assets WHERE status != 'DISPOSED' LIMIT 1;`);
    if (active.length === 0 || active[0]!.values.length === 0) return 0;
    const curMonth = ledgerDate().slice(0, 7);
    return processDepreciation(db, curMonth, false).entriesPosted;
  } catch {
    // Ignore if no assets or empty ledger
    return 0;
  }
}

function defaultDemoCurrency(): "CNY" | "USD" {
  try {
    const saved = localStorage.getItem("topaz.demo.currency");
    if (saved === "USD" || saved === "CNY") return saved;
    const lang = localStorage.getItem("topaz.language") || navigator.language || "en";
    return lang.toLowerCase().startsWith("zh") ? "CNY" : "USD";
  } catch {
    return "USD";
  }
}

async function createEngine(): Promise<EngineInstance> {
  const wasmUrl = new URL("./sql-wasm-browser.wasm", document.baseURI).href;
  const [SQL, existing] = await Promise.all([
    initSqlJs({ locateFile: () => wasmUrl }),
    loadPersistedBytes(),
  ]);

  const rawDb = existing ? new SQL.Database(existing) : new SQL.Database();
  migrateSqlJs(rawDb);
  const db = drizzle(rawDb) as unknown as DB;

  if (BUILD_MODE === "demo") {
    seedDemoLedger(db, undefined, defaultDemoCurrency());
  } else {
    const alreadySeeded =
      existing !== null &&
      (() => {
        try {
          const res = rawDb.exec(`SELECT 1 FROM app_settings WHERE key = 'seeded_defaults' LIMIT 1;`);
          return res.length > 0 && res[0]!.values.length > 0;
        } catch {
          return false;
        }
      })();
    if (!alreadySeeded) {
      seedMinimalAccounts(db);
      // Persist in the background so cold-start first paint never stalls on disk I/O
      void schedulePersist(rawDb).catch(() => {});
    }
    // Defer completed-month depreciation & due auto-post subscriptions so initial bootstrap returns immediately
    setTimeout(() => {
      void (async () => {
        try {
          const posted = catchUpCompletedDepreciation(rawDb, db);
          const subRes = await processDueSubscriptions(db);
          if (posted > 0 || subRes.chargedCount > 0) {
            void schedulePersist(rawDb).catch(() => {});
          }
        } catch {
          // Ignore background catch-up errors
        }
      })();
    }, 600);
  }

  const app = buildHonoApp(db);
  return { SQL, rawDb, db, app };
}

function getEngine(): Promise<EngineInstance> {
  if (!enginePromise) {
    enginePromise = createEngine().catch((err) => {
      enginePromise = null;
      throw err;
    });
  }
  return enginePromise;
}

export function warmupEngine(): void {
  void getEngine().catch(() => {});
}

function schedulePersist(rawDb: SqlJsDatabase): Promise<void> {
  if (BUILD_MODE === "demo") return Promise.resolve();
  const bytes = rawDb.export();
  writeQueue = writeQueue.then(() => persistBytes(bytes));
  return writeQueue;
}

export async function localFetch(path: string, init: RequestInit): Promise<Response> {
  const engine = await getEngine();
  const url = `http://local.topaz${path.startsWith("/") ? path : "/" + path}`;
  const method = (init.method ?? "GET").toUpperCase();
  const res = await engine.app.fetch(new Request(url, init));
  if (res.ok && method !== "GET" && method !== "HEAD") {
    await schedulePersist(engine.rawDb);
  }
  return res;
}

export async function resetDemoLedger(baseCurrency?: "CNY" | "USD"): Promise<void> {
  if (BUILD_MODE !== "demo") return;
  const targetCurrency = baseCurrency ?? defaultDemoCurrency();
  try {
    localStorage.setItem("topaz.demo.currency", targetCurrency);
  } catch {
    // ignore
  }
  const engine = await getEngine();
  engine.rawDb.close();
  const freshRaw = new engine.SQL.Database();
  migrateSqlJs(freshRaw);
  const freshDb = drizzle(freshRaw) as unknown as DB;
  seedDemoLedger(freshDb, undefined, targetCurrency);
  engine.rawDb = freshRaw;
  engine.db = freshDb;
  engine.app = buildHonoApp(freshDb);
}

export async function exportSqliteBytes(): Promise<Uint8Array> {
  const engine = await getEngine();
  return engine.rawDb.export();
}

export async function importSqliteBytes(bytes: Uint8Array): Promise<void> {
  if (bytes.length < 100) {
    throw new Error("File is too small to be a valid SQLite database.");
  }
  const header = new TextDecoder().decode(bytes.subarray(0, 16));
  if (header !== SQLITE_HEADER) {
    throw new Error("Selected file is not a valid SQLite 3 database (.sqlite).");
  }

  const engine = await getEngine();
  const candidateRaw = new engine.SQL.Database(bytes);
  try {
    migrateSqlJs(candidateRaw);
    const candidateDb = drizzle(candidateRaw) as unknown as DB;
    const accts = listAccounts(candidateDb);
    if (accts.length === 0) {
      seedMinimalAccounts(candidateDb);
    }
    engine.rawDb.close();
    engine.rawDb = candidateRaw;
    engine.db = candidateDb;
    engine.app = buildHonoApp(candidateDb);
    await schedulePersist(engine.rawDb);
  } catch (err) {
    candidateRaw.close();
    throw err;
  }
}

export async function testSyncDriverConnection(driver: SyncDriver) {
  return driver.testConnection();
}

export async function runSyncWithDriver(params: {
  driver: SyncDriver;
  state: LocalSyncState;
  strategy?: SyncStrategy;
}): Promise<SyncResult> {
  const engine = await getEngine();
  const result = await syncLedger({
    db: engine.db,
    driver: params.driver,
    state: params.state,
    strategy: params.strategy,
  });
  if (result.action === "pulled" || result.action === "merged") {
    await schedulePersist(engine.rawDb);
  }
  return result;
}

export async function testWebDavConnection(config: WebDavConfig) {
  return testSyncDriverConnection(createWebDavDriver(config));
}

export async function runWebDavSync(params: {
  webdav: WebDavConfig;
  state: LocalSyncState;
  strategy?: SyncStrategy;
}): Promise<SyncResult> {
  return runSyncWithDriver({
    driver: createWebDavDriver(params.webdav),
    state: params.state,
    strategy: params.strategy,
  });
}

export async function testTopazServerConnection(config: TopazServerConfig) {
  return testSyncDriverConnection(createTopazServerDriver(config));
}

export async function runTopazServerSync(params: {
  server: TopazServerConfig;
  state: LocalSyncState;
  strategy?: SyncStrategy;
}): Promise<SyncResult> {
  return runSyncWithDriver({
    driver: createTopazServerDriver(params.server),
    state: params.state,
    strategy: params.strategy,
  });
}

import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
export type { DB } from "./types";

function restrictDbPermissions(path: string) {
  for (const suffix of ["", "-wal", "-shm"]) {
    const file = path + suffix;
    if (existsSync(file)) {
      try {
        chmodSync(file, 0o600);
      } catch {
        // Ignore on filesystems that do not support POSIX chmod.
      }
    }
  }
}

export function openDatabase(path: string) {
  const isFileDb = path !== ":memory:" && !path.startsWith("file:");
  if (isFileDb) {
    mkdirSync(dirname(resolve(path)), { recursive: true });
  }
  const sqlite = new Database(path, { create: true, strict: true });
  try {
    sqlite.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = OFF; PRAGMA journal_mode = WAL");
    if (isFileDb) restrictDbPermissions(path);
    const db = drizzle(sqlite);
    migrate(db, { migrationsFolder: resolve(import.meta.dir, "../../drizzle") });
    sqlite.exec("PRAGMA foreign_keys = ON");
    const fkViolations = sqlite.query("PRAGMA foreign_key_check").all();
    if (fkViolations.length > 0) {
      throw new Error(`Foreign key integrity check failed after migration (${fkViolations.length} rows)`);
    }
    if (isFileDb) restrictDbPermissions(path);
    return db;
  } catch (error) {
    sqlite.close();
    throw error;
  }
}

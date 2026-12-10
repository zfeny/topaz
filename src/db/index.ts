import { Database } from "bun:sqlite";
import { resolve } from "node:path";
import { drizzle, type BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";

export type DB = BunSQLiteDatabase;

export function openDatabase(path: string) {
  const sqlite = new Database(path, { create: true, strict: true });
  try {
    sqlite.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL");
    const db = drizzle(sqlite);
    migrate(db, { migrationsFolder: resolve(import.meta.dir, "../../drizzle") });
    return db;
  } catch (error) {
    sqlite.close();
    throw error;
  }
}

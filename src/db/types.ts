import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";

// Shared synchronous SQLite database type compatible with both bun:sqlite and sql.js (WASM).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DB = BaseSQLiteDatabase<"sync", any, Record<string, never>>;

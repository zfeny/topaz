import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { openDatabase } from "../src/db";
import journal from "../drizzle/meta/_journal.json";

test("upgrading a populated copy of migration 0000 preserves every original column and index", () => {
  const folder = mkdtempSync(join(tmpdir(), "topaz-migration-"));
  const original = new Database(join(folder, "original.sqlite"));
  try {
    mkdirSync(join(folder, "meta"));
    writeFileSync(
      join(folder, "meta/_journal.json"),
      JSON.stringify({ ...journal, entries: journal.entries.slice(0, 1) }),
    );
    copyFileSync(join(import.meta.dir, "../drizzle/0000_initial.sql"), join(folder, "0000_initial.sql"));
    migrate(drizzle(original), { migrationsFolder: folder });
    original.exec(`
      PRAGMA foreign_keys = ON;
      INSERT INTO accounts(id,name,root_type,subtype,currency,include_in_liquid) VALUES
        ('bank','Travel','ASSET','CHECKING','THB',1), ('cost','Desk','ASSET','FIXED_ORIG','CNY',0),
        ('dep','Desk depreciation','ASSET','FIXED_DEPR','CNY',0);
      INSERT INTO journal_entries(id,entry_date,description,intent_type,cashflow_type,source_intent_json)
        VALUES('buy','2024-03-10','Desk','ASSET_BUY','CAPEX','{}');
      INSERT INTO postings VALUES('credit','buy','bank','THB',-50000,0.2,-10000),('debit','buy','cost','CNY',10000,1,10000);
      INSERT INTO fixed_assets(id,name,orig_account_id,depr_account_id,purchase_date,purchase_price_minor,salvage_value_minor,useful_life_months,depr_method)
        VALUES('desk','Desk','cost','dep','2024-03-10',10000,100,12,'SYD');
      INSERT INTO exchange_rates VALUES('2024-03-10','THB','CNY',0.2);
    `);
    const path = join(folder, "copy.sqlite");
    original.query("VACUUM INTO ?").run(path);
    const upgraded = openDatabase(path).$client;
    try {
      for (const table of ["accounts", "journal_entries", "postings", "fixed_assets", "exchange_rates"]) {
        const columns = original
          .query<{ name: string }, []>(`pragma table_info(${table})`)
          .all()
          .map((c) => c.name);
        const query = `select ${columns.join(",")} from ${table} order by rowid`;
        expect(upgraded.query(query).all()).toEqual(original.query(query).all());
      }
      expect(
        upgraded.query("select distinct card_template, fx_markup_bps, wallet_group from accounts").values(),
      ).toEqual([["SINGLE", 0, null]]);
      expect(
        upgraded
          .query("select settlement_status, spent_currency, spent_amount_minor from journal_entries")
          .values(),
      ).toEqual([["SETTLED", null, null]]);
      for (const [name, column] of [
        ["posting_account", "account_id"],
        ["posting_entry", "entry_id"],
        ["journal_date", "entry_date"],
      ])
        expect(
          upgraded
            .query<{ name: string }, []>(`pragma index_info(${name})`)
            .all()
            .map((c) => c.name),
        ).toEqual([column]);
      expect(upgraded.query("pragma foreign_key_check").all()).toEqual([]);
      expect(upgraded.query("pragma integrity_check").values()).toEqual([["ok"]]);
    } finally {
      upgraded.close();
    }
  } finally {
    original.close();
    rmSync(folder, { recursive: true });
  }
});

test("settlement migration restores replayable actual amounts and CNY identity rates", async () => {
  const db = new Database(":memory:");
  try {
    db.exec(await Bun.file(new URL("../drizzle/0000_initial.sql", import.meta.url)).text());
    db.exec(await Bun.file(new URL("../drizzle/0001_card_settlement.sql", import.meta.url)).text());
    db.exec(`
      INSERT INTO accounts(id,name,root_type,subtype,currency,include_in_liquid) VALUES
        ('card','Card','LIABILITY','CREDIT','CNY',1), ('expense','Goods','EXPENSE','OPERATING_EXPENSE','CNY',0);
      INSERT INTO journal_entries(id,entry_date,description,intent_type,cashflow_type,source_intent_json,
        settlement_status,spent_currency,spent_amount_minor) VALUES
        ('paid','2025-01-01','Goods','EXPENSE','OPERATING','{"spentCurrency":"JPY","spentAmountMinor":101}','SETTLED','JPY',101),
        ('open','2025-01-02','Goods','EXPENSE','OPERATING','{"spentCurrency":"JPY","spentAmountMinor":101}','ESTIMATED','JPY',101);
      INSERT INTO postings VALUES
        ('a','paid','card','CNY',-520,0.051485,-520), ('b','paid','expense','CNY',520,0.051485,520),
        ('c','open','card','CNY',-510,1,-510), ('d','open','expense','CNY',510,1,510);
    `);
    db.exec(await Bun.file(new URL("../drizzle/0002_settled_card_postings.sql", import.meta.url)).text());
    expect(db.query("SELECT fx_rate, orig_amount, base_amount FROM postings ORDER BY id").values())
      .toEqual([[1, -520, -520], [1, 520, 520], [1, -510, -510], [1, 510, 510]]);
    expect(db.query("SELECT json_extract(source_intent_json, '$.actualBaseAmountMinor') FROM journal_entries ORDER BY id").values())
      .toEqual([[null], [520]]);
  } finally {
    db.close();
  }
});

import type { Database as SqlJsDatabase } from "sql.js";

export type SqlMigration = {
  tag: string;
  when: number;
  statements: string[];
};

// Exact mirror of drizzle/meta/_journal.json + drizzle/0000..0005.sql (verified by tests/local-wasm.test.ts).
// Recording __drizzle_migrations ensures .sqlite files exported from WASM/Android open seamlessly on Bun/Docker.
export const MIGRATIONS: SqlMigration[] = [
  {
    tag: "0000_initial",
    when: 1796873389855,
    statements: [
      `CREATE TABLE \`accounts\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`name\` text NOT NULL,
	\`parent_id\` text,
	\`root_type\` text NOT NULL,
	\`subtype\` text NOT NULL,
	\`currency\` text NOT NULL,
	\`include_in_liquid\` integer NOT NULL,
	\`is_archived\` integer DEFAULT false NOT NULL,
	\`created_at\` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (\`parent_id\`) REFERENCES \`accounts\`(\`id\`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "valid_root_type" CHECK("accounts"."root_type" in ('ASSET','LIABILITY','EQUITY','INCOME','EXPENSE')),
	CONSTRAINT "valid_subtype" CHECK("accounts"."subtype" in ('CASH','CHECKING','SAVING','RECEIVABLE','INVESTMENT','FIXED_ORIG','FIXED_DEPR','CREDIT','OPENING_EQUITY','UNREALIZED_PNL','DEPRECIATION_EXP','DISPOSAL_PNL','OPERATING_INCOME','OPERATING_EXPENSE'))
);`,
      `CREATE TABLE \`exchange_rates\` (
	\`date\` text NOT NULL,
	\`from_currency\` text NOT NULL,
	\`to_currency\` text NOT NULL,
	\`rate\` real NOT NULL,
	PRIMARY KEY(\`date\`, \`from_currency\`, \`to_currency\`),
	CONSTRAINT "positive_rate" CHECK("exchange_rates"."rate" > 0)
);`,
      `CREATE TABLE \`fixed_assets\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`name\` text NOT NULL,
	\`orig_account_id\` text NOT NULL,
	\`depr_account_id\` text NOT NULL,
	\`purchase_date\` text NOT NULL,
	\`purchase_price_minor\` integer NOT NULL,
	\`salvage_value_minor\` integer NOT NULL,
	\`useful_life_months\` integer NOT NULL,
	\`depr_method\` text NOT NULL,
	\`status\` text DEFAULT 'ACTIVE' NOT NULL,
	\`disposed_date\` text,
	\`disposed_proceeds_minor\` integer,
	\`last_depr_month\` text,
	\`created_at\` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	\`pre_disposal_month\` text,
	\`pre_disposal_status\` text,
	FOREIGN KEY (\`orig_account_id\`) REFERENCES \`accounts\`(\`id\`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (\`depr_account_id\`) REFERENCES \`accounts\`(\`id\`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "valid_depr_method" CHECK("fixed_assets"."depr_method" in ('STRAIGHT_LINE','SYD')),
	CONSTRAINT "valid_status" CHECK("fixed_assets"."status" in ('ACTIVE','IDLE','DISPOSED')),
	CONSTRAINT "integer_purchase_price_minor" CHECK(typeof("fixed_assets"."purchase_price_minor") = 'integer' and abs("fixed_assets"."purchase_price_minor") <= 9007199254740991),
	CONSTRAINT "integer_salvage_value_minor" CHECK(typeof("fixed_assets"."salvage_value_minor") = 'integer' and abs("fixed_assets"."salvage_value_minor") <= 9007199254740991),
	CONSTRAINT "asset_terms" CHECK("fixed_assets"."salvage_value_minor" >= 0 and "fixed_assets"."salvage_value_minor" <= "fixed_assets"."purchase_price_minor" and "fixed_assets"."useful_life_months" > 0)
);`,
      `CREATE UNIQUE INDEX \`fixed_assets_orig_account_id_unique\` ON \`fixed_assets\` (\`orig_account_id\`);`,
      `CREATE UNIQUE INDEX \`fixed_assets_depr_account_id_unique\` ON \`fixed_assets\` (\`depr_account_id\`);`,
      `CREATE TABLE \`journal_entries\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`entry_date\` text NOT NULL,
	\`description\` text NOT NULL,
	\`intent_type\` text NOT NULL,
	\`cashflow_type\` text NOT NULL,
	\`source_intent_json\` text NOT NULL,
	\`tags\` text DEFAULT '[]' NOT NULL,
	\`created_at\` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "valid_intent_type" CHECK("journal_entries"."intent_type" in ('EXPENSE','INCOME','TRANSFER','ASSET_BUY','ASSET_DISPOSE','DEPRECIATION','INVEST_REVALUE','OPENING')),
	CONSTRAINT "valid_cashflow_type" CHECK("journal_entries"."cashflow_type" in ('OPERATING','CAPEX','ASSET_DISPOSE_CASH','INVEST_FLOW','NON_CASH'))
);`,
      `CREATE INDEX \`journal_date\` ON \`journal_entries\` (\`entry_date\`);`,
      `CREATE TABLE \`postings\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`entry_id\` text NOT NULL,
	\`account_id\` text NOT NULL,
	\`orig_currency\` text NOT NULL,
	\`orig_amount\` integer NOT NULL,
	\`fx_rate\` real NOT NULL,
	\`base_amount\` integer NOT NULL,
	FOREIGN KEY (\`entry_id\`) REFERENCES \`journal_entries\`(\`id\`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (\`account_id\`) REFERENCES \`accounts\`(\`id\`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "integer_orig_amount" CHECK(typeof("postings"."orig_amount") = 'integer' and abs("postings"."orig_amount") <= 9007199254740991),
	CONSTRAINT "integer_base_amount" CHECK(typeof("postings"."base_amount") = 'integer' and abs("postings"."base_amount") <= 9007199254740991),
	CONSTRAINT "positive_fx" CHECK("postings"."fx_rate" > 0)
);`,
      `CREATE INDEX \`posting_entry\` ON \`postings\` (\`entry_id\`);`,
      `CREATE INDEX \`posting_account\` ON \`postings\` (\`account_id\`);`,
    ],
  },
  {
    tag: "0001_card_settlement",
    when: 1796884613758,
    statements: [
      `ALTER TABLE \`accounts\` ADD \`card_template\` text DEFAULT 'SINGLE' NOT NULL;`,
      `ALTER TABLE \`accounts\` ADD \`fx_markup_bps\` integer DEFAULT 0 NOT NULL;`,
      `ALTER TABLE \`accounts\` ADD \`wallet_group\` text;`,
      `ALTER TABLE \`journal_entries\` ADD \`settlement_status\` text DEFAULT 'SETTLED' NOT NULL;`,
      `ALTER TABLE \`journal_entries\` ADD \`spent_currency\` text;`,
      `ALTER TABLE \`journal_entries\` ADD \`spent_amount_minor\` integer;`,
    ],
  },
  {
    tag: "0002_settled_card_postings",
    when: 1796895621163,
    statements: [
      `-- Earlier settlements stored the card's effective foreign rate on both CNY legs.
UPDATE journal_entries
SET source_intent_json = json_set(source_intent_json, '$.actualBaseAmountMinor', (
  SELECT base_amount FROM postings
  WHERE entry_id = journal_entries.id AND base_amount > 0
))
WHERE settlement_status = 'SETTLED' AND spent_currency IS NOT NULL
  AND intent_type IN ('EXPENSE', 'ASSET_BUY');`,
      `UPDATE postings SET fx_rate = 1
WHERE orig_currency = 'CNY' AND fx_rate <> 1 AND entry_id IN (
  SELECT id FROM journal_entries WHERE settlement_status = 'SETTLED' AND spent_currency IS NOT NULL
);`,
    ],
  },
  {
    tag: "0003_budget_exclusion",
    when: 1798294000000,
    statements: [
      `ALTER TABLE \`journal_entries\` ADD \`exclude_from_budget\` integer DEFAULT 0 NOT NULL;`,
    ],
  },
  {
    tag: "0004_app_settings",
    when: 1798344000000,
    statements: [
      `CREATE TABLE IF NOT EXISTS \`app_settings\` (
	\`key\` text PRIMARY KEY NOT NULL,
	\`value\` text NOT NULL
);`,
    ],
  },
  {
    tag: "0005_goals",
    when: 1798368000000,
    statements: [
      `CREATE TABLE IF NOT EXISTS \`savings_goals\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`name\` text NOT NULL,
	\`kind\` text NOT NULL,
	\`target_minor\` integer NOT NULL,
	\`target_date\` text,
	\`status\` text DEFAULT 'ACTIVE' NOT NULL,
	\`source_asset_id\` text,
	\`fulfilled_entry_id\` text,
	\`fulfilled_asset_id\` text,
	\`fulfilled_date\` text,
	\`notes\` text DEFAULT '' NOT NULL,
	\`created_at\` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (\`source_asset_id\`) REFERENCES \`fixed_assets\`(\`id\`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (\`fulfilled_entry_id\`) REFERENCES \`journal_entries\`(\`id\`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (\`fulfilled_asset_id\`) REFERENCES \`fixed_assets\`(\`id\`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT \`valid_kind\` CHECK(\`savings_goals\`.\`kind\` in ('ASSET_PURCHASE','EXPENSE')),
	CONSTRAINT \`valid_status\` CHECK(\`savings_goals\`.\`status\` in ('ACTIVE','FULFILLED','CANCELLED')),
	CONSTRAINT \`integer_target_minor\` CHECK(typeof(\`savings_goals\`.\`target_minor\`) = 'integer' and \`savings_goals\`.\`target_minor\` > 0 and \`savings_goals\`.\`target_minor\` <= 9007199254740991)
);`,
      `CREATE TABLE IF NOT EXISTS \`savings_goal_events\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`goal_id\` text NOT NULL,
	\`event_date\` text NOT NULL,
	\`delta_minor\` integer NOT NULL,
	\`note\` text DEFAULT '' NOT NULL,
	\`linked_entry_id\` text,
	\`created_at\` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (\`goal_id\`) REFERENCES \`savings_goals\`(\`id\`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (\`linked_entry_id\`) REFERENCES \`journal_entries\`(\`id\`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT \`integer_delta_minor\` CHECK(typeof(\`savings_goal_events\`.\`delta_minor\`) = 'integer' and \`savings_goal_events\`.\`delta_minor\` != 0 and abs(\`savings_goal_events\`.\`delta_minor\`) <= 9007199254740991)
);`,
      `CREATE INDEX IF NOT EXISTS \`goal_events_goal_date\` ON \`savings_goal_events\` (\`goal_id\`,\`event_date\`);`,
    ],
  },
  {
    tag: "0006_subscriptions",
    when: 1798600000000,
    statements: [
      `ALTER TABLE \`journal_entries\` ADD \`subscription_id\` text;`,
      `CREATE TABLE IF NOT EXISTS \`subscriptions\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`name\` text NOT NULL,
	\`amount_minor\` integer NOT NULL,
	\`currency\` text NOT NULL,
	\`billing_cycle\` text DEFAULT 'MONTHLY' NOT NULL,
	\`cycle_months\` integer DEFAULT 1 NOT NULL,
	\`next_billing_date\` text NOT NULL,
	\`last_billed_date\` text,
	\`last_billed_entry_id\` text,
	\`payment_account_id\` text NOT NULL,
	\`expense_account_id\` text NOT NULL,
	\`auto_post\` integer DEFAULT 0 NOT NULL,
	\`is_essential\` integer DEFAULT 0 NOT NULL,
	\`status\` text DEFAULT 'ACTIVE' NOT NULL,
	\`trial_end_date\` text,
	\`notes\` text DEFAULT '' NOT NULL,
	\`created_at\` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (\`last_billed_entry_id\`) REFERENCES \`journal_entries\`(\`id\`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (\`payment_account_id\`) REFERENCES \`accounts\`(\`id\`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (\`expense_account_id\`) REFERENCES \`accounts\`(\`id\`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT \`valid_billing_cycle\` CHECK(\`subscriptions\`.\`billing_cycle\` in ('WEEKLY','MONTHLY','QUARTERLY','SEMIANNUAL','YEARLY','CUSTOM_MONTHS')),
	CONSTRAINT \`valid_status\` CHECK(\`subscriptions\`.\`status\` in ('TRIAL','ACTIVE','PAUSED','CANCELLED')),
	CONSTRAINT \`integer_sub_amount_minor\` CHECK(typeof(\`subscriptions\`.\`amount_minor\`) = 'integer' and \`subscriptions\`.\`amount_minor\` > 0 and \`subscriptions\`.\`amount_minor\` <= 9007199254740991),
	CONSTRAINT \`positive_cycle_months\` CHECK(typeof(\`subscriptions\`.\`cycle_months\`) = 'integer' and \`subscriptions\`.\`cycle_months\` >= 1 and \`subscriptions\`.\`cycle_months\` <= 120)
);`,
      `CREATE INDEX IF NOT EXISTS \`subscriptions_next_billing\` ON \`subscriptions\` (\`status\`,\`next_billing_date\`);`,
    ],
  },
  {
    tag: "0007_asset_revalue_and_loan",
    when: 1798650000000,
    statements: [
      `CREATE TABLE \`__new_accounts\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`name\` text NOT NULL,
	\`parent_id\` text,
	\`root_type\` text NOT NULL,
	\`subtype\` text NOT NULL,
	\`currency\` text NOT NULL,
	\`card_template\` text DEFAULT 'SINGLE' NOT NULL,
	\`fx_markup_bps\` integer DEFAULT 0 NOT NULL,
	\`wallet_group\` text,
	\`include_in_liquid\` integer NOT NULL,
	\`is_archived\` integer DEFAULT false NOT NULL,
	\`created_at\` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (\`parent_id\`) REFERENCES \`accounts\`(\`id\`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "valid_root_type" CHECK("__new_accounts"."root_type" in ('ASSET','LIABILITY','EQUITY','INCOME','EXPENSE')),
	CONSTRAINT "valid_subtype" CHECK("__new_accounts"."subtype" in ('CASH','CHECKING','SAVING','RECEIVABLE','INVESTMENT','FIXED_ORIG','FIXED_DEPR','CREDIT','LOAN','OPENING_EQUITY','UNREALIZED_PNL','DEPRECIATION_EXP','DISPOSAL_PNL','OPERATING_INCOME','OPERATING_EXPENSE'))
);`,
      `INSERT INTO \`__new_accounts\` (\`id\`, \`name\`, \`parent_id\`, \`root_type\`, \`subtype\`, \`currency\`, \`card_template\`, \`fx_markup_bps\`, \`wallet_group\`, \`include_in_liquid\`, \`is_archived\`, \`created_at\`)
SELECT \`id\`, \`name\`, \`parent_id\`, \`root_type\`, \`subtype\`, \`currency\`, \`card_template\`, \`fx_markup_bps\`, \`wallet_group\`, \`include_in_liquid\`, \`is_archived\`, \`created_at\` FROM \`accounts\`;`,
      `DROP TABLE \`accounts\`;`,
      `ALTER TABLE \`__new_accounts\` RENAME TO \`accounts\`;`,
      `CREATE TABLE \`__new_fixed_assets\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`name\` text NOT NULL,
	\`orig_account_id\` text NOT NULL,
	\`depr_account_id\` text NOT NULL,
	\`purchase_date\` text NOT NULL,
	\`purchase_price_minor\` integer NOT NULL,
	\`salvage_value_minor\` integer NOT NULL,
	\`useful_life_months\` integer NOT NULL,
	\`depr_method\` text NOT NULL,
	\`status\` text DEFAULT 'ACTIVE' NOT NULL,
	\`disposed_date\` text,
	\`disposed_proceeds_minor\` integer,
	\`last_depr_month\` text,
	\`created_at\` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	\`pre_disposal_month\` text,
	\`pre_disposal_status\` text,
	FOREIGN KEY (\`orig_account_id\`) REFERENCES \`accounts\`(\`id\`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (\`depr_account_id\`) REFERENCES \`accounts\`(\`id\`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "valid_depr_method" CHECK("__new_fixed_assets"."depr_method" in ('STRAIGHT_LINE','SYD','MARKET_VALUED')),
	CONSTRAINT "valid_status" CHECK("__new_fixed_assets"."status" in ('ACTIVE','IDLE','DISPOSED')),
	CONSTRAINT "integer_purchase_price_minor" CHECK(typeof("__new_fixed_assets"."purchase_price_minor") = 'integer' and abs("__new_fixed_assets"."purchase_price_minor") <= 9007199254740991),
	CONSTRAINT "integer_salvage_value_minor" CHECK(typeof("__new_fixed_assets"."salvage_value_minor") = 'integer' and abs("__new_fixed_assets"."salvage_value_minor") <= 9007199254740991),
	CONSTRAINT "asset_terms" CHECK("__new_fixed_assets"."salvage_value_minor" >= 0 and "__new_fixed_assets"."salvage_value_minor" <= "__new_fixed_assets"."purchase_price_minor" and "__new_fixed_assets"."useful_life_months" > 0)
);`,
      `INSERT INTO \`__new_fixed_assets\` (\`id\`, \`name\`, \`orig_account_id\`, \`depr_account_id\`, \`purchase_date\`, \`purchase_price_minor\`, \`salvage_value_minor\`, \`useful_life_months\`, \`depr_method\`, \`status\`, \`disposed_date\`, \`disposed_proceeds_minor\`, \`last_depr_month\`, \`created_at\`, \`pre_disposal_month\`, \`pre_disposal_status\`)
SELECT \`id\`, \`name\`, \`orig_account_id\`, \`depr_account_id\`, \`purchase_date\`, \`purchase_price_minor\`, \`salvage_value_minor\`, \`useful_life_months\`, \`depr_method\`, \`status\`, \`disposed_date\`, \`disposed_proceeds_minor\`, \`last_depr_month\`, \`created_at\`, \`pre_disposal_month\`, \`pre_disposal_status\` FROM \`fixed_assets\`;`,
      `DROP TABLE \`fixed_assets\`;`,
      `ALTER TABLE \`__new_fixed_assets\` RENAME TO \`fixed_assets\`;`,
      `CREATE UNIQUE INDEX \`fixed_assets_orig_account_id_unique\` ON \`fixed_assets\` (\`orig_account_id\`);`,
      `CREATE UNIQUE INDEX \`fixed_assets_depr_account_id_unique\` ON \`fixed_assets\` (\`depr_account_id\`);`,
      `CREATE TABLE \`__new_journal_entries\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`entry_date\` text NOT NULL,
	\`description\` text NOT NULL,
	\`intent_type\` text NOT NULL,
	\`cashflow_type\` text NOT NULL,
	\`settlement_status\` text DEFAULT 'SETTLED' NOT NULL,
	\`spent_currency\` text,
	\`spent_amount_minor\` integer,
	\`exclude_from_budget\` integer DEFAULT 0 NOT NULL,
	\`subscription_id\` text,
	\`source_intent_json\` text NOT NULL,
	\`tags\` text DEFAULT '[]' NOT NULL,
	\`created_at\` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "valid_intent_type" CHECK("__new_journal_entries"."intent_type" in ('EXPENSE','INCOME','TRANSFER','ASSET_BUY','ASSET_DISPOSE','ASSET_REVALUE','DEPRECIATION','INVEST_REVALUE','OPENING')),
	CONSTRAINT "valid_cashflow_type" CHECK("__new_journal_entries"."cashflow_type" in ('OPERATING','CAPEX','ASSET_DISPOSE_CASH','INVEST_FLOW','NON_CASH'))
);`,
      `INSERT INTO \`__new_journal_entries\` (\`id\`, \`entry_date\`, \`description\`, \`intent_type\`, \`cashflow_type\`, \`settlement_status\`, \`spent_currency\`, \`spent_amount_minor\`, \`exclude_from_budget\`, \`subscription_id\`, \`source_intent_json\`, \`tags\`, \`created_at\`)
SELECT \`id\`, \`entry_date\`, \`description\`, \`intent_type\`, \`cashflow_type\`, \`settlement_status\`, \`spent_currency\`, \`spent_amount_minor\`, \`exclude_from_budget\`, \`subscription_id\`, \`source_intent_json\`, \`tags\`, \`created_at\` FROM \`journal_entries\`;`,
      `DROP TABLE \`journal_entries\`;`,
      `ALTER TABLE \`__new_journal_entries\` RENAME TO \`journal_entries\`;`,
      `CREATE INDEX \`journal_date\` ON \`journal_entries\` (\`entry_date\`);`,
    ],
  },
  {
    tag: "0008_expense_refund",
    when: 1798700000000,
    statements: [
      `CREATE TABLE \`__new_journal_entries\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`entry_date\` text NOT NULL,
	\`description\` text NOT NULL,
	\`intent_type\` text NOT NULL,
	\`cashflow_type\` text NOT NULL,
	\`settlement_status\` text DEFAULT 'SETTLED' NOT NULL,
	\`spent_currency\` text,
	\`spent_amount_minor\` integer,
	\`exclude_from_budget\` integer DEFAULT 0 NOT NULL,
	\`subscription_id\` text,
	\`source_intent_json\` text NOT NULL,
	\`tags\` text DEFAULT '[]' NOT NULL,
	\`created_at\` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "valid_intent_type" CHECK("__new_journal_entries"."intent_type" in ('EXPENSE','EXPENSE_REFUND','INCOME','TRANSFER','ASSET_BUY','ASSET_DISPOSE','ASSET_REVALUE','DEPRECIATION','INVEST_REVALUE','OPENING')),
	CONSTRAINT "valid_cashflow_type" CHECK("__new_journal_entries"."cashflow_type" in ('OPERATING','CAPEX','ASSET_DISPOSE_CASH','INVEST_FLOW','NON_CASH'))
);`,
      `INSERT INTO \`__new_journal_entries\` (\`id\`, \`entry_date\`, \`description\`, \`intent_type\`, \`cashflow_type\`, \`settlement_status\`, \`spent_currency\`, \`spent_amount_minor\`, \`exclude_from_budget\`, \`subscription_id\`, \`source_intent_json\`, \`tags\`, \`created_at\`)
SELECT \`id\`, \`entry_date\`, \`description\`, \`intent_type\`, \`cashflow_type\`, \`settlement_status\`, \`spent_currency\`, \`spent_amount_minor\`, \`exclude_from_budget\`, \`subscription_id\`, \`source_intent_json\`, \`tags\`, \`created_at\` FROM \`journal_entries\`;`,
      `DROP TABLE \`journal_entries\`;`,
      `ALTER TABLE \`__new_journal_entries\` RENAME TO \`journal_entries\`;`,
      `CREATE INDEX \`journal_date\` ON \`journal_entries\` (\`entry_date\`);`,
    ],
  },
];

export function migrateSqlJs(rawDb: SqlJsDatabase) {
  rawDb.run("PRAGMA foreign_keys = OFF;");
  rawDb.run(`
    CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at numeric
    );
  `);
  const res = rawDb.exec(`SELECT created_at FROM "__drizzle_migrations" ORDER BY created_at DESC LIMIT 1;`);
  const lastCreatedAt = res.length > 0 && res[0]!.values.length > 0 ? Number(res[0]!.values[0]![0]) : -1;

  for (const m of MIGRATIONS) {
    if (m.when <= lastCreatedAt) continue;
    rawDb.run("BEGIN IMMEDIATE;");
    try {
      for (const stmt of m.statements) {
        rawDb.run(stmt);
      }
      rawDb.run(
        `INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES (?, ?);`,
        [m.tag, m.when],
      );
      rawDb.run("COMMIT;");
    } catch (err) {
      rawDb.run("ROLLBACK;");
      rawDb.run("PRAGMA foreign_keys = ON;");
      throw err;
    }
  }
  rawDb.run("PRAGMA foreign_keys = ON;");
}

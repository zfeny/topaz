CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`parent_id` text,
	`root_type` text NOT NULL,
	`subtype` text NOT NULL,
	`currency` text NOT NULL,
	`include_in_liquid` integer NOT NULL,
	`is_archived` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`parent_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "valid_root_type" CHECK("accounts"."root_type" in ('ASSET','LIABILITY','EQUITY','INCOME','EXPENSE')),
	CONSTRAINT "valid_subtype" CHECK("accounts"."subtype" in ('CASH','CHECKING','SAVING','RECEIVABLE','INVESTMENT','FIXED_ORIG','FIXED_DEPR','CREDIT','OPENING_EQUITY','UNREALIZED_PNL','DEPRECIATION_EXP','DISPOSAL_PNL','OPERATING_INCOME','OPERATING_EXPENSE'))
);
--> statement-breakpoint
CREATE TABLE `exchange_rates` (
	`date` text NOT NULL,
	`from_currency` text NOT NULL,
	`to_currency` text NOT NULL,
	`rate` real NOT NULL,
	PRIMARY KEY(`date`, `from_currency`, `to_currency`),
	CONSTRAINT "positive_rate" CHECK("exchange_rates"."rate" > 0)
);
--> statement-breakpoint
CREATE TABLE `fixed_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`orig_account_id` text NOT NULL,
	`depr_account_id` text NOT NULL,
	`purchase_date` text NOT NULL,
	`purchase_price_minor` integer NOT NULL,
	`salvage_value_minor` integer NOT NULL,
	`useful_life_months` integer NOT NULL,
	`depr_method` text NOT NULL,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`disposed_date` text,
	`disposed_proceeds_minor` integer,
	`last_depr_month` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`pre_disposal_month` text,
	`pre_disposal_status` text,
	FOREIGN KEY (`orig_account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`depr_account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "valid_depr_method" CHECK("fixed_assets"."depr_method" in ('STRAIGHT_LINE','SYD')),
	CONSTRAINT "valid_status" CHECK("fixed_assets"."status" in ('ACTIVE','IDLE','DISPOSED')),
	CONSTRAINT "integer_purchase_price_minor" CHECK(typeof("fixed_assets"."purchase_price_minor") = 'integer' and abs("fixed_assets"."purchase_price_minor") <= 9007199254740991),
	CONSTRAINT "integer_salvage_value_minor" CHECK(typeof("fixed_assets"."salvage_value_minor") = 'integer' and abs("fixed_assets"."salvage_value_minor") <= 9007199254740991),
	CONSTRAINT "asset_terms" CHECK("fixed_assets"."salvage_value_minor" >= 0 and "fixed_assets"."salvage_value_minor" <= "fixed_assets"."purchase_price_minor" and "fixed_assets"."useful_life_months" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fixed_assets_orig_account_id_unique` ON `fixed_assets` (`orig_account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `fixed_assets_depr_account_id_unique` ON `fixed_assets` (`depr_account_id`);--> statement-breakpoint
CREATE TABLE `journal_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`entry_date` text NOT NULL,
	`description` text NOT NULL,
	`intent_type` text NOT NULL,
	`cashflow_type` text NOT NULL,
	`source_intent_json` text NOT NULL,
	`tags` text DEFAULT '[]' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "valid_intent_type" CHECK("journal_entries"."intent_type" in ('EXPENSE','INCOME','TRANSFER','ASSET_BUY','ASSET_DISPOSE','DEPRECIATION','INVEST_REVALUE','OPENING')),
	CONSTRAINT "valid_cashflow_type" CHECK("journal_entries"."cashflow_type" in ('OPERATING','CAPEX','ASSET_DISPOSE_CASH','INVEST_FLOW','NON_CASH'))
);
--> statement-breakpoint
CREATE INDEX `journal_date` ON `journal_entries` (`entry_date`);--> statement-breakpoint
CREATE TABLE `postings` (
	`id` text PRIMARY KEY NOT NULL,
	`entry_id` text NOT NULL,
	`account_id` text NOT NULL,
	`orig_currency` text NOT NULL,
	`orig_amount` integer NOT NULL,
	`fx_rate` real NOT NULL,
	`base_amount` integer NOT NULL,
	FOREIGN KEY (`entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "integer_orig_amount" CHECK(typeof("postings"."orig_amount") = 'integer' and abs("postings"."orig_amount") <= 9007199254740991),
	CONSTRAINT "integer_base_amount" CHECK(typeof("postings"."base_amount") = 'integer' and abs("postings"."base_amount") <= 9007199254740991),
	CONSTRAINT "positive_fx" CHECK("postings"."fx_rate" > 0)
);
--> statement-breakpoint
CREATE INDEX `posting_entry` ON `postings` (`entry_id`);--> statement-breakpoint
CREATE INDEX `posting_account` ON `postings` (`account_id`);
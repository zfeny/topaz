CREATE TABLE `__new_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`parent_id` text,
	`root_type` text NOT NULL,
	`subtype` text NOT NULL,
	`currency` text NOT NULL,
	`card_template` text DEFAULT 'SINGLE' NOT NULL,
	`fx_markup_bps` integer DEFAULT 0 NOT NULL,
	`wallet_group` text,
	`include_in_liquid` integer NOT NULL,
	`is_archived` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`parent_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "valid_root_type" CHECK("__new_accounts"."root_type" in ('ASSET','LIABILITY','EQUITY','INCOME','EXPENSE')),
	CONSTRAINT "valid_subtype" CHECK("__new_accounts"."subtype" in ('CASH','CHECKING','SAVING','RECEIVABLE','INVESTMENT','FIXED_ORIG','FIXED_DEPR','CREDIT','LOAN','OPENING_EQUITY','UNREALIZED_PNL','DEPRECIATION_EXP','DISPOSAL_PNL','OPERATING_INCOME','OPERATING_EXPENSE'))
);
--> statement-breakpoint
INSERT INTO `__new_accounts` (`id`, `name`, `parent_id`, `root_type`, `subtype`, `currency`, `card_template`, `fx_markup_bps`, `wallet_group`, `include_in_liquid`, `is_archived`, `created_at`)
SELECT `id`, `name`, `parent_id`, `root_type`, `subtype`, `currency`, `card_template`, `fx_markup_bps`, `wallet_group`, `include_in_liquid`, `is_archived`, `created_at` FROM `accounts`;
--> statement-breakpoint
DROP TABLE `accounts`;
--> statement-breakpoint
ALTER TABLE `__new_accounts` RENAME TO `accounts`;
--> statement-breakpoint
CREATE TABLE `__new_fixed_assets` (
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
	CONSTRAINT "valid_depr_method" CHECK("__new_fixed_assets"."depr_method" in ('STRAIGHT_LINE','SYD','MARKET_VALUED')),
	CONSTRAINT "valid_status" CHECK("__new_fixed_assets"."status" in ('ACTIVE','IDLE','DISPOSED')),
	CONSTRAINT "integer_purchase_price_minor" CHECK(typeof("__new_fixed_assets"."purchase_price_minor") = 'integer' and abs("__new_fixed_assets"."purchase_price_minor") <= 9007199254740991),
	CONSTRAINT "integer_salvage_value_minor" CHECK(typeof("__new_fixed_assets"."salvage_value_minor") = 'integer' and abs("__new_fixed_assets"."salvage_value_minor") <= 9007199254740991),
	CONSTRAINT "asset_terms" CHECK("__new_fixed_assets"."salvage_value_minor" >= 0 and "__new_fixed_assets"."salvage_value_minor" <= "__new_fixed_assets"."purchase_price_minor" and "__new_fixed_assets"."useful_life_months" > 0)
);
--> statement-breakpoint
INSERT INTO `__new_fixed_assets` (`id`, `name`, `orig_account_id`, `depr_account_id`, `purchase_date`, `purchase_price_minor`, `salvage_value_minor`, `useful_life_months`, `depr_method`, `status`, `disposed_date`, `disposed_proceeds_minor`, `last_depr_month`, `created_at`, `pre_disposal_month`, `pre_disposal_status`)
SELECT `id`, `name`, `orig_account_id`, `depr_account_id`, `purchase_date`, `purchase_price_minor`, `salvage_value_minor`, `useful_life_months`, `depr_method`, `status`, `disposed_date`, `disposed_proceeds_minor`, `last_depr_month`, `created_at`, `pre_disposal_month`, `pre_disposal_status` FROM `fixed_assets`;
--> statement-breakpoint
DROP TABLE `fixed_assets`;
--> statement-breakpoint
ALTER TABLE `__new_fixed_assets` RENAME TO `fixed_assets`;
--> statement-breakpoint
CREATE UNIQUE INDEX `fixed_assets_orig_account_id_unique` ON `fixed_assets` (`orig_account_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `fixed_assets_depr_account_id_unique` ON `fixed_assets` (`depr_account_id`);
--> statement-breakpoint
CREATE TABLE `__new_journal_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`entry_date` text NOT NULL,
	`description` text NOT NULL,
	`intent_type` text NOT NULL,
	`cashflow_type` text NOT NULL,
	`settlement_status` text DEFAULT 'SETTLED' NOT NULL,
	`spent_currency` text,
	`spent_amount_minor` integer,
	`exclude_from_budget` integer DEFAULT 0 NOT NULL,
	`subscription_id` text,
	`source_intent_json` text NOT NULL,
	`tags` text DEFAULT '[]' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "valid_intent_type" CHECK("__new_journal_entries"."intent_type" in ('EXPENSE','INCOME','TRANSFER','ASSET_BUY','ASSET_DISPOSE','ASSET_REVALUE','DEPRECIATION','INVEST_REVALUE','OPENING')),
	CONSTRAINT "valid_cashflow_type" CHECK("__new_journal_entries"."cashflow_type" in ('OPERATING','CAPEX','ASSET_DISPOSE_CASH','INVEST_FLOW','NON_CASH'))
);
--> statement-breakpoint
INSERT INTO `__new_journal_entries` (`id`, `entry_date`, `description`, `intent_type`, `cashflow_type`, `settlement_status`, `spent_currency`, `spent_amount_minor`, `exclude_from_budget`, `subscription_id`, `source_intent_json`, `tags`, `created_at`)
SELECT `id`, `entry_date`, `description`, `intent_type`, `cashflow_type`, `settlement_status`, `spent_currency`, `spent_amount_minor`, `exclude_from_budget`, `subscription_id`, `source_intent_json`, `tags`, `created_at` FROM `journal_entries`;
--> statement-breakpoint
DROP TABLE `journal_entries`;
--> statement-breakpoint
ALTER TABLE `__new_journal_entries` RENAME TO `journal_entries`;
--> statement-breakpoint
CREATE INDEX `journal_date` ON `journal_entries` (`entry_date`);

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
	CONSTRAINT "valid_intent_type" CHECK("__new_journal_entries"."intent_type" in ('EXPENSE','EXPENSE_REFUND','INCOME','TRANSFER','ASSET_BUY','ASSET_DISPOSE','ASSET_REVALUE','DEPRECIATION','INVEST_REVALUE','OPENING')),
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

ALTER TABLE `accounts` ADD `card_template` text DEFAULT 'SINGLE' NOT NULL;--> statement-breakpoint
ALTER TABLE `accounts` ADD `fx_markup_bps` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `accounts` ADD `wallet_group` text;--> statement-breakpoint
ALTER TABLE `journal_entries` ADD `settlement_status` text DEFAULT 'SETTLED' NOT NULL;--> statement-breakpoint
ALTER TABLE `journal_entries` ADD `spent_currency` text;--> statement-breakpoint
ALTER TABLE `journal_entries` ADD `spent_amount_minor` integer;
ALTER TABLE `journal_entries` ADD `subscription_id` text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `subscriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`billing_cycle` text DEFAULT 'MONTHLY' NOT NULL,
	`cycle_months` integer DEFAULT 1 NOT NULL,
	`next_billing_date` text NOT NULL,
	`last_billed_date` text,
	`last_billed_entry_id` text,
	`payment_account_id` text NOT NULL,
	`expense_account_id` text NOT NULL,
	`auto_post` integer DEFAULT 0 NOT NULL,
	`is_essential` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`trial_end_date` text,
	`notes` text DEFAULT '' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`last_billed_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`payment_account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`expense_account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT `valid_billing_cycle` CHECK(`subscriptions`.`billing_cycle` in ('WEEKLY','MONTHLY','QUARTERLY','SEMIANNUAL','YEARLY','CUSTOM_MONTHS')),
	CONSTRAINT `valid_status` CHECK(`subscriptions`.`status` in ('TRIAL','ACTIVE','PAUSED','CANCELLED')),
	CONSTRAINT `integer_sub_amount_minor` CHECK(typeof(`subscriptions`.`amount_minor`) = 'integer' and `subscriptions`.`amount_minor` > 0 and `subscriptions`.`amount_minor` <= 9007199254740991),
	CONSTRAINT `positive_cycle_months` CHECK(typeof(`subscriptions`.`cycle_months`) = 'integer' and `subscriptions`.`cycle_months` >= 1 and `subscriptions`.`cycle_months` <= 120)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `subscriptions_next_billing` ON `subscriptions` (`status`,`next_billing_date`);

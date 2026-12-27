CREATE TABLE IF NOT EXISTS `savings_goals` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`target_minor` integer NOT NULL,
	`target_date` text,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`source_asset_id` text,
	`fulfilled_entry_id` text,
	`fulfilled_asset_id` text,
	`fulfilled_date` text,
	`notes` text DEFAULT '' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`source_asset_id`) REFERENCES `fixed_assets`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`fulfilled_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`fulfilled_asset_id`) REFERENCES `fixed_assets`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT `valid_kind` CHECK(`savings_goals`.`kind` in ('ASSET_PURCHASE','EXPENSE')),
	CONSTRAINT `valid_status` CHECK(`savings_goals`.`status` in ('ACTIVE','FULFILLED','CANCELLED')),
	CONSTRAINT `integer_target_minor` CHECK(typeof(`savings_goals`.`target_minor`) = 'integer' and `savings_goals`.`target_minor` > 0 and `savings_goals`.`target_minor` <= 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `savings_goal_events` (
	`id` text PRIMARY KEY NOT NULL,
	`goal_id` text NOT NULL,
	`event_date` text NOT NULL,
	`delta_minor` integer NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`linked_entry_id` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`goal_id`) REFERENCES `savings_goals`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`linked_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT `integer_delta_minor` CHECK(typeof(`savings_goal_events`.`delta_minor`) = 'integer' and `savings_goal_events`.`delta_minor` != 0 and abs(`savings_goal_events`.`delta_minor`) <= 9007199254740991)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `goal_events_goal_date` ON `savings_goal_events` (`goal_id`,`event_date`);

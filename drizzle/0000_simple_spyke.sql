CREATE TABLE `timer_sessions` (
	`code` text PRIMARY KEY NOT NULL,
	`host_hash` text NOT NULL,
	`revision` integer NOT NULL,
	`last_request_id` text,
	`state_json` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `timer_sessions_expires_at_idx` ON `timer_sessions` (`expires_at`);
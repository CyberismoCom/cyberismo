CREATE TABLE `docs` (
	`id` integer PRIMARY KEY NOT NULL,
	`path` text NOT NULL,
	`prefix` text NOT NULL,
	`key` text NOT NULL,
	`hash` text NOT NULL,
	`title` text NOT NULL,
	`card_type` text NOT NULL,
	`state` text NOT NULL,
	`category` text NOT NULL,
	FOREIGN KEY (`path`) REFERENCES `projects`(`path`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `docs_path_key` ON `docs` (`path`,`key`);--> statement-breakpoint
CREATE INDEX `docs_title` ON `docs` (`path`,"title" COLLATE NOCASE,`prefix`,`key`);--> statement-breakpoint
CREATE TABLE `field_values` (
	`doc` integer NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`s` text,
	`n` real,
	FOREIGN KEY (`doc`) REFERENCES `docs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `field_values_s` ON `field_values` (`name`,`type`,`s`,`doc`);--> statement-breakpoint
CREATE INDEX `field_values_n` ON `field_values` (`name`,`type`,`n`,`doc`);--> statement-breakpoint
CREATE INDEX `field_values_doc` ON `field_values` (`doc`);--> statement-breakpoint
CREATE TABLE `labels` (
	`doc` integer NOT NULL,
	`label` text NOT NULL,
	FOREIGN KEY (`doc`) REFERENCES `docs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `labels_label` ON `labels` (`label`,`doc`);--> statement-breakpoint
CREATE INDEX `labels_doc` ON `labels` (`doc`);
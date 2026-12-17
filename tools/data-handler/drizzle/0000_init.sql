CREATE TABLE `meta` (
	`name` text PRIMARY KEY NOT NULL,
	`version` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `projects` (
	`path` text PRIMARY KEY NOT NULL,
	`prefix` text NOT NULL
);

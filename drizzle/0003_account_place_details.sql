CREATE TABLE `account_place_details` (
	`owner` text NOT NULL,
	`place_id` text NOT NULL,
	`details` text NOT NULL,
	PRIMARY KEY(`owner`, `place_id`)
);

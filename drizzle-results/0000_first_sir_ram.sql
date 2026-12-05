CREATE TABLE "entries" (
	"revision" integer NOT NULL,
	"shift" integer NOT NULL,
	"roll_no" text NOT NULL,
	"raw_quarters" integer NOT NULL,
	"normalised_hundredths" integer NOT NULL,
	CONSTRAINT "entries_revision_shift_roll_no_pk" PRIMARY KEY("revision","shift","roll_no")
);
--> statement-breakpoint
CREATE TABLE "publications" (
	"revision" integer PRIMARY KEY NOT NULL,
	"publish_at" timestamp with time zone NOT NULL,
	"reason" text NOT NULL,
	"total" integer NOT NULL,
	"complete" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX "entries_candidate" ON "entries" USING btree ("shift","roll_no");
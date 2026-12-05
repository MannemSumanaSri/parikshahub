CREATE TABLE "normalisation_runs" (
	"version" serial PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'REQUESTED' NOT NULL,
	"key_versions" jsonb NOT NULL,
	"stats" jsonb,
	"reason" text
);
--> statement-breakpoint
CREATE TABLE "results" (
	"normalisation_version" integer NOT NULL,
	"shift" integer NOT NULL,
	"roll_no" text NOT NULL,
	"key_version" integer NOT NULL,
	"raw_quarters" integer NOT NULL,
	"wrong" integer NOT NULL,
	"normalised_hundredths" integer NOT NULL,
	"sheet_sha256" text NOT NULL,
	CONSTRAINT "results_normalisation_version_shift_roll_no_pk" PRIMARY KEY("normalisation_version","shift","roll_no")
);

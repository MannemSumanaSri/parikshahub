CREATE TABLE "cards" (
	"release_no" integer NOT NULL,
	"applicant_id" text NOT NULL,
	"centre_id" text NOT NULL,
	"shift" integer NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	CONSTRAINT "cards_release_no_applicant_id_pk" PRIMARY KEY("release_no","applicant_id")
);
--> statement-breakpoint
CREATE TABLE "faults" (
	"name" text PRIMARY KEY NOT NULL,
	"after_cards" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "releases" (
	"release_no" integer PRIMARY KEY NOT NULL,
	"total" integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX "cards_applicant" ON "cards" USING btree ("applicant_id");
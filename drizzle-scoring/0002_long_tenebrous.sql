CREATE SEQUENCE "public"."revision_numbers" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "publications" (
	"revision" integer PRIMARY KEY NOT NULL,
	"normalisation_version" integer NOT NULL,
	"publish_at" timestamp with time zone NOT NULL,
	"reason" text NOT NULL,
	CONSTRAINT "publications_normalisation_version_unique" UNIQUE("normalisation_version")
);

CREATE TABLE "answer_keys" (
	"shift" integer NOT NULL,
	"version" integer NOT NULL,
	"items" jsonb NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "answer_keys_shift_version_pk" PRIMARY KEY("shift","version")
);
--> statement-breakpoint
CREATE TABLE "chunks" (
	"upload_id" text NOT NULL,
	"n" integer NOT NULL,
	CONSTRAINT "chunks_upload_id_n_pk" PRIMARY KEY("upload_id","n")
);
--> statement-breakpoint
CREATE TABLE "conflicts" (
	"shift" integer NOT NULL,
	"roll_no" text NOT NULL,
	"sha256" text NOT NULL,
	"hub_id" text NOT NULL,
	CONSTRAINT "conflicts_shift_roll_no_sha256_pk" PRIMARY KEY("shift","roll_no","sha256")
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"correlation_id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "scores" (
	"shift" integer NOT NULL,
	"roll_no" text NOT NULL,
	"key_version" integer NOT NULL,
	"raw_quarters" integer NOT NULL,
	"wrong" integer NOT NULL,
	"sheet_sha256" text NOT NULL,
	CONSTRAINT "scores_shift_roll_no_key_version_pk" PRIMARY KEY("shift","roll_no","key_version")
);
--> statement-breakpoint
CREATE TABLE "sheets" (
	"shift" integer NOT NULL,
	"roll_no" text NOT NULL,
	"sha256" text NOT NULL,
	"object_key" text NOT NULL,
	"hub_id" text NOT NULL,
	"status" text DEFAULT 'RECEIVED' NOT NULL,
	"answers" text,
	CONSTRAINT "sheets_shift_roll_no_pk" PRIMARY KEY("shift","roll_no")
);
--> statement-breakpoint
CREATE TABLE "uploads" (
	"id" text PRIMARY KEY NOT NULL,
	"shift" integer NOT NULL,
	"roll_no" text NOT NULL,
	"sha256" text NOT NULL,
	"size" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chunks" ADD CONSTRAINT "chunks_upload_id_uploads_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."uploads"("id") ON DELETE no action ON UPDATE no action;
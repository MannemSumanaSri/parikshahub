CREATE TABLE "applicants" (
	"id" text PRIMARY KEY NOT NULL,
	"applied_at" bigint NOT NULL,
	"preferences" text[] NOT NULL,
	"needs_ground_floor" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assignments" (
	"run_id" uuid NOT NULL,
	"applicant_id" text NOT NULL,
	"centre_id" text NOT NULL,
	"shift" integer NOT NULL,
	"ground_floor" boolean NOT NULL,
	"preference_rank" integer,
	CONSTRAINT "assignments_run_id_applicant_id_pk" PRIMARY KEY("run_id","applicant_id")
);
--> statement-breakpoint
CREATE TABLE "centres" (
	"id" text PRIMARY KEY NOT NULL,
	"district" text NOT NULL,
	"seats" integer NOT NULL,
	"ground_seats" integer NOT NULL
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
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'REQUESTED' NOT NULL,
	"placed" integer,
	"unplaced" integer,
	"input_hash" text,
	"result_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assignments_centre" ON "assignments" USING btree ("run_id","centre_id","shift");
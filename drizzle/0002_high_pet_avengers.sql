CREATE TABLE "objection_decisions" (
	"shift" integer NOT NULL,
	"question" integer NOT NULL,
	"outcome" text NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "objection_decisions_shift_question_pk" PRIMARY KEY("shift","question")
);
--> statement-breakpoint
CREATE TABLE "objections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"applicant_id" text NOT NULL,
	"shift" integer NOT NULL,
	"question" integer NOT NULL,
	"amount_paise" integer DEFAULT 10000 NOT NULL,
	"status" text DEFAULT 'FILED' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "refunds" (
	"objection_id" uuid PRIMARY KEY NOT NULL,
	"amount_paise" integer NOT NULL,
	"status" text DEFAULT 'REQUESTED' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_objection_id_objections_id_fk" FOREIGN KEY ("objection_id") REFERENCES "public"."objections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "one_objection_per_question" ON "objections" USING btree ("applicant_id","shift","question");--> statement-breakpoint
CREATE INDEX "objections_question" ON "objections" USING btree ("shift","question");--> statement-breakpoint
CREATE INDEX "refunds_due" ON "refunds" USING btree ("status","created_at");
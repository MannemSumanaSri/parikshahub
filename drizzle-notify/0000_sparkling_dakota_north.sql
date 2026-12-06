CREATE TABLE "limiter" (
	"channel" text PRIMARY KEY NOT NULL,
	"next_free" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"revision" integer NOT NULL,
	"shift" integer NOT NULL,
	"roll_no" text NOT NULL,
	"channel" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"send_after" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	"checked_at" timestamp with time zone,
	CONSTRAINT "messages_revision_shift_roll_no_channel_pk" PRIMARY KEY("revision","shift","roll_no","channel")
);
--> statement-breakpoint
CREATE INDEX "messages_due" ON "messages" USING btree ("channel","status","send_after");
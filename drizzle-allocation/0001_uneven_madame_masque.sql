CREATE SEQUENCE "public"."release_numbers" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "release_no" integer;
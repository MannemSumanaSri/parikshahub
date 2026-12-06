import { pgTable, text, integer, jsonb, timestamp, primaryKey, serial, pgSequence } from 'drizzle-orm/pg-core';
export { outbox } from '../shared/schema.js';

export const uploads = pgTable('uploads', {
  id: text('id').primaryKey(), // hash of shift, roll number and content
  shift: integer('shift').notNull(),
  rollNo: text('roll_no').notNull(),
  sha256: text('sha256').notNull(),
  size: integer('size').notNull(),
});

export const chunks = pgTable('chunks', {
  uploadId: text('upload_id').notNull().references(() => uploads.id),
  n: integer('n').notNull(),
}, (t) => [primaryKey({ columns: [t.uploadId, t.n] })]);

export const sheets = pgTable('sheets', {
  shift: integer('shift').notNull(),
  rollNo: text('roll_no').notNull(),
  sha256: text('sha256').notNull(),
  objectKey: text('object_key').notNull(),
  hubId: text('hub_id').notNull(),
  status: text('status').notNull().default('RECEIVED'), // RECEIVED | READ | REVIEW | CORRUPT
  answers: text('answers'),
}, (t) => [primaryKey({ columns: [t.shift, t.rollNo] })]); // one sheet per candidate

// Same candidate, different image: kept for a person to resolve, never overwritten.
export const conflicts = pgTable('conflicts', {
  shift: integer('shift').notNull(),
  rollNo: text('roll_no').notNull(),
  sha256: text('sha256').notNull(),
  hubId: text('hub_id').notNull(),
}, (t) => [primaryKey({ columns: [t.shift, t.rollNo, t.sha256] })]);

export const answerKeys = pgTable('answer_keys', {
  shift: integer('shift').notNull(),
  version: integer('version').notNull(),
  items: jsonb('items').notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.shift, t.version] })]);

export const scores = pgTable('scores', {
  shift: integer('shift').notNull(),
  rollNo: text('roll_no').notNull(),
  keyVersion: integer('key_version').notNull(),
  rawQuarters: integer('raw_quarters').notNull(),
  wrong: integer('wrong').notNull(),
  sheetSha256: text('sheet_sha256').notNull(), // traces the mark to its image
}, (t) => [primaryKey({ columns: [t.shift, t.rollNo, t.keyVersion] })]); // never scored twice

// One version covers all shifts at once, so no shift can be left on an old key.
export const normalisationRuns = pgTable('normalisation_runs', {
  version: serial('version').primaryKey(),
  status: text('status').notNull().default('REQUESTED'), // REQUESTED | DONE | BLOCKED
  keyVersions: jsonb('key_versions').notNull(),
  stats: jsonb('stats'),
  reason: text('reason'),
});

export const results = pgTable('results', {
  normalisationVersion: integer('normalisation_version').notNull(),
  shift: integer('shift').notNull(),
  rollNo: text('roll_no').notNull(),
  keyVersion: integer('key_version').notNull(),
  rawQuarters: integer('raw_quarters').notNull(),
  wrong: integer('wrong').notNull(),
  normalisedHundredths: integer('normalised_hundredths').notNull(),
  sheetSha256: text('sheet_sha256').notNull(),
}, (t) => [primaryKey({ columns: [t.normalisationVersion, t.shift, t.rollNo] })]);

// A sequence of its own, so a demo reset never reuses a revision number.
export const revisionNumbers = pgSequence('revision_numbers');

export const publications = pgTable('publications', {
  revision: integer('revision').primaryKey(),
  normalisationVersion: integer('normalisation_version').notNull().unique(),
  publishAt: timestamp('publish_at', { withTimezone: true }).notNull(),
  reason: text('reason').notNull(),
});

// A one-shot fault for scenario 11: the sheet worker crashes after this many scored rows.
export const faults = pgTable('faults', {
  name: text('name').primaryKey(),
  afterRows: integer('after_rows').notNull(),
});

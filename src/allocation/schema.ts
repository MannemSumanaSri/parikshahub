import { pgTable, text, integer, boolean, bigint, uuid, timestamp, primaryKey, index, pgSequence } from 'drizzle-orm/pg-core';
export { outbox } from '../shared/schema.js';

export const releaseNumbers = pgSequence('release_numbers');

export const centres = pgTable('centres', {
  id: text('id').primaryKey(),
  district: text('district').notNull(),
  seats: integer('seats').notNull(),
  groundSeats: integer('ground_seats').notNull(),
  cancelled: boolean('cancelled').notNull().default(false),
});

export const applicants = pgTable('applicants', {
  id: text('id').primaryKey(),
  appliedAt: bigint('applied_at', { mode: 'number' }).notNull(),
  preferences: text('preferences').array().notNull(),
  needsGroundFloor: boolean('needs_ground_floor').notNull(),
});

export const runs = pgTable('runs', {
  id: uuid('id').primaryKey(),
  status: text('status').notNull().default('REQUESTED'), // REQUESTED | DONE
  placed: integer('placed'),
  unplaced: integer('unplaced'),
  inputHash: text('input_hash'),
  resultHash: text('result_hash'),
  releaseNo: integer('release_no'), // set once, when seats are released
  // Set for a run that only re-places the people of a cancelled centre, starting from this run.
  baseRunId: uuid('base_run_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const assignments = pgTable('assignments', {
  runId: uuid('run_id').notNull().references(() => runs.id),
  applicantId: text('applicant_id').notNull(),
  centreId: text('centre_id').notNull(),
  shift: integer('shift').notNull(),
  groundFloor: boolean('ground_floor').notNull(),
  preferenceRank: integer('preference_rank'),
}, (t) => [
  primaryKey({ columns: [t.runId, t.applicantId] }), // one seat per candidate per run
  index('assignments_centre').on(t.runId, t.centreId, t.shift),
]);

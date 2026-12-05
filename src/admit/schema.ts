import { pgTable, text, integer, primaryKey, index } from 'drizzle-orm/pg-core';

export const releases = pgTable('releases', {
  releaseNo: integer('release_no').primaryKey(),
  total: integer('total').notNull(),
});

export const cards = pgTable('cards', {
  releaseNo: integer('release_no').notNull(),
  applicantId: text('applicant_id').notNull(),
  centreId: text('centre_id').notNull(),
  shift: integer('shift').notNull(),
  status: text('status').notNull().default('PENDING'), // PENDING | READY
}, (t) => [
  primaryKey({ columns: [t.releaseNo, t.applicantId] }), // no duplicate cards
  index('cards_applicant').on(t.applicantId),
]);

// Fault injection for scenarios; only read when DEMO_FAULTS=1.
export const faults = pgTable('faults', {
  name: text('name').primaryKey(),
  afterCards: integer('after_cards').notNull(),
});

import { pgTable, text, integer, primaryKey, index, timestamp } from 'drizzle-orm/pg-core';
export { outbox } from '../shared/schema.js';

export const releases = pgTable('releases', {
  releaseNo: integer('release_no').primaryKey(),
  total: integer('total').notNull(),
});

export const cards = pgTable('cards', {
  releaseNo: integer('release_no').notNull(),
  applicantId: text('applicant_id').notNull(),
  // Counts photo changes. A card is current only if no newer (release, version) exists for the applicant.
  version: integer('version').notNull().default(0),
  centreId: text('centre_id').notNull(),
  shift: integer('shift').notNull(),
  status: text('status').notNull().default('PENDING'), // PENDING | READY
}, (t) => [
  primaryKey({ columns: [t.releaseNo, t.applicantId, t.version] }), // no duplicate cards
  index('cards_applicant').on(t.applicantId),
]);

// Fault injection for scenarios; only read when DEMO_FAULTS=1.
export const faults = pgTable('faults', {
  name: text('name').primaryKey(),
  afterCards: integer('after_cards').notNull(),
});

// The newest photo of each applicant; the image itself is in object storage.
export const photos = pgTable('photos', {
  applicantId: text('applicant_id').primaryKey(),
  version: integer('version').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

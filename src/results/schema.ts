import { pgTable, text, integer, boolean, timestamp, primaryKey, index } from 'drizzle-orm/pg-core';

export const publications = pgTable('publications', {
  revision: integer('revision').primaryKey(),
  publishAt: timestamp('publish_at', { withTimezone: true }).notNull(),
  reason: text('reason').notNull(),
  total: integer('total').notNull(),
  complete: boolean('complete').notNull().default(false),
});

export const entries = pgTable('entries', {
  revision: integer('revision').notNull(),
  shift: integer('shift').notNull(),
  rollNo: text('roll_no').notNull(),
  raw: integer('raw_quarters').notNull(),
  normalised: integer('normalised_hundredths').notNull(),
}, (t) => [
  primaryKey({ columns: [t.revision, t.shift, t.rollNo] }),
  index('entries_candidate').on(t.shift, t.rollNo),
]);

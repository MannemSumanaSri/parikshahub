import { pgTable, text, integer, timestamp, primaryKey, index } from 'drizzle-orm/pg-core';

export const messages = pgTable('messages', {
  revision: integer('revision').notNull(),
  shift: integer('shift').notNull(),
  rollNo: text('roll_no').notNull(),
  channel: text('channel').notNull(), // sms | whatsapp
  status: text('status').notNull().default('PENDING'), // PENDING | SENT | DELIVERED | FAILED | UNREACHED
  sendAfter: timestamp('send_after', { withTimezone: true }).notNull(),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  checkedAt: timestamp('checked_at', { withTimezone: true }),
}, (t) => [
  // One row per notification and channel, so the same one is never queued twice.
  primaryKey({ columns: [t.revision, t.shift, t.rollNo, t.channel] }),
  index('messages_due').on(t.channel, t.status, t.sendAfter),
]);

export const limiter = pgTable('limiter', {
  channel: text('channel').primaryKey(),
  nextFree: timestamp('next_free', { withTimezone: true }).notNull(),
});

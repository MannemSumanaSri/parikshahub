import { sql } from 'drizzle-orm';
import { pgTable, text, integer, timestamp, jsonb, uuid, uniqueIndex, primaryKey } from 'drizzle-orm/pg-core';

export const payments = pgTable('payments', {
  orderId: uuid('order_id').primaryKey(),
  applicationId: text('application_id').notNull(),
  amountPaise: integer('amount_paise').notNull(),
  status: text('status').notNull().default('PENDING'), // PENDING | PAID | DUPLICATE
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // One live order, and at most one successful charge, per application.
  uniqueIndex('one_pending_order').on(t.applicationId).where(sql`status = 'PENDING'`),
  uniqueIndex('one_paid_fee').on(t.applicationId).where(sql`status = 'PAID'`),
]);

export const outbox = pgTable('outbox', {
  id: uuid('id').primaryKey().defaultRandom(),
  type: text('type').notNull(),
  version: integer('version').notNull().default(1),
  correlationId: text('correlation_id').notNull(),
  payload: jsonb('payload').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  publishedAt: timestamp('published_at', { withTimezone: true }),
});

export const inbox = pgTable('inbox', {
  consumer: text('consumer').notNull(),
  eventId: uuid('event_id').notNull(),
}, (t) => [primaryKey({ columns: [t.consumer, t.eventId] })]);

import { sql } from 'drizzle-orm';
import { pgTable, text, integer, timestamp, jsonb, uuid, uniqueIndex, index, primaryKey } from 'drizzle-orm/pg-core';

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

// An objection to one question of the answer key. Costs 100 rupees, paid through the gateway.
// Its id is also the order id at the gateway and the refund id.
export const objections = pgTable('objections', {
  id: uuid('id').primaryKey().defaultRandom(),
  applicantId: text('applicant_id').notNull(),
  shift: integer('shift').notNull(),
  question: integer('question').notNull(),
  amountPaise: integer('amount_paise').notNull().default(10000),
  status: text('status').notNull().default('FILED'), // FILED | PAID
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('one_objection_per_question').on(t.applicantId, t.shift, t.question),
  index('objections_question').on(t.shift, t.question),
]);

// The experts' decision on a question. It covers every objection to it, now and later.
export const objectionDecisions = pgTable('objection_decisions', {
  shift: integer('shift').notNull(),
  question: integer('question').notNull(),
  outcome: text('outcome').notNull(), // UPHELD | REJECTED
  decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.shift, t.question] })]);

// One row per refund owed, which is also the work queue of the refund worker.
export const refunds = pgTable('refunds', {
  objectionId: uuid('objection_id').primaryKey().references(() => objections.id), // at most one refund
  amountPaise: integer('amount_paise').notNull(),
  status: text('status').notNull().default('REQUESTED'), // REQUESTED | REFUNDED
  attempts: integer('attempts').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  doneAt: timestamp('done_at', { withTimezone: true }),
}, (t) => [index('refunds_due').on(t.status, t.createdAt)]);

import amqp from 'amqplib';
import type pg from 'pg';
import { tx } from './db.js';

export const EXCHANGE = 'events';
/** Every publisher declares every queue, so nothing is dropped before a worker first starts. */
export const QUEUES: Record<string, string | string[]> = {
  'allocation.run': 'allocation.requested',
  'cards.generate': 'seats.released',
  // Urgent work: a reissued card (centre moved, photo changed). Workers look here first.
  'cards.urgent': ['seats.reissued', 'card.regenerate'],
  'notify.moves': 'seats.moved',
  'sheets.read': 'sheet.received',
  'keys.score': 'key.published',
  'normalise.run': 'normalisation.requested',
  'results.apply': 'results.published',
  'notify.results': 'results.published',
};
export type Event = { id: string; type: string; version: number; correlationId: string; payload: unknown };

/** Publishes committed outbox rows. A crash can repeat a message, never lose one. */
export async function relayOnce(pool: pg.Pool, publish: (e: Event) => Promise<void>) {
  return tx(pool, async (c) => {
    const { rows } = await c.query(
      `SELECT id, type, version, correlation_id AS "correlationId", payload FROM outbox
       WHERE published_at IS NULL ORDER BY created_at LIMIT 100 FOR UPDATE SKIP LOCKED`);
    for (const e of rows as Event[]) {
      await publish(e);
      await c.query('UPDATE outbox SET published_at = now() WHERE id = $1', [e.id]);
    }
    return rows.length;
  });
}

/** Runs the handler at most once per event: dedupe row and effects commit together. */
export async function handleOnce(
  pool: pg.Pool, consumer: string, e: Event, handler: (c: pg.PoolClient) => Promise<void>,
) {
  return tx(pool, async (c) => {
    const r = await c.query(
      'INSERT INTO inbox (consumer, event_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [consumer, e.id]);
    if (r.rowCount === 0) return false;
    await handler(c);
    return true;
  });
}

export async function connectBroker(url: string) {
  const conn = await amqp.connect(url);
  const ch = await conn.createConfirmChannel();
  await ch.assertExchange(EXCHANGE, 'topic', { durable: true });
  for (const [queue, key] of Object.entries(QUEUES)) {
    await ch.assertQueue(`${queue}.dead`, { durable: true });
    await ch.assertQueue(queue, { durable: true });
    for (const k of [key].flat()) await ch.bindQueue(queue, EXCHANGE, k);
  }
  /** Runs the handler; a failure is copied to a delayed retry queue, then to the dead queue. */
  async function handle(queue: string, msg: amqp.ConsumeMessage | amqp.GetMessage, handler: (e: Event) => Promise<void>, maxRetries: number) {
    try {
      await handler(JSON.parse(msg.content.toString()) as Event);
    } catch (err) {
      const attempt = Number(msg.properties.headers?.attempt ?? 0) + 1;
      console.error(JSON.stringify({ queue, attempt, id: msg.properties.messageId, error: String(err) }));
      let target = `${queue}.dead`;
      if (attempt <= maxRetries) {
        const delay = 1000 * 2 ** (attempt - 1);
        target = `${queue}.retry.${delay}`;
        await ch.assertQueue(target, {
          durable: true, messageTtl: delay, deadLetterExchange: '', deadLetterRoutingKey: queue });
      }
      ch.sendToQueue(target, msg.content, {
        persistent: true, messageId: msg.properties.messageId, headers: { attempt } });
      await ch.waitForConfirms();
    }
    ch.ack(msg); // only after success, or after the copy is safely queued
  }
  return {
    conn, ch,
    async publish(e: Event) {
      ch.publish(EXCHANGE, e.type, Buffer.from(JSON.stringify(e)), { persistent: true, messageId: e.id });
      await ch.waitForConfirms();
    },
    /** Work queue with delayed retries and a dead-letter queue. Run N copies to scale. */
    async consume(queue: string, handler: (e: Event) => Promise<void>, prefetch = 1, maxRetries = 5) {
      if (!QUEUES[queue]) throw new Error(`undeclared queue ${queue}`);
      await ch.prefetch(prefetch);
      await ch.consume(queue, async (msg) => {
        if (msg) await handle(queue, msg, handler, maxRetries);
      });
    },
    /**
     * Takes work from the first queue that has any, so an urgent queue is always served before
     * a bulk one. Waits only for the message in progress, never for the bulk backlog.
     */
    async consumeInOrder(queues: string[], handler: (e: Event) => Promise<void>, maxRetries = 5): Promise<never> {
      for (const q of queues) if (!QUEUES[q]) throw new Error(`undeclared queue ${q}`);
      for (;;) {
        let worked = false;
        for (const q of queues) {
          const msg = await ch.get(q);
          if (!msg) continue;
          await handle(q, msg, handler, maxRetries);
          worked = true;
          break; // look at the most urgent queue again
        }
        if (!worked) await new Promise((r) => setTimeout(r, 200));
      }
    },
  };
}

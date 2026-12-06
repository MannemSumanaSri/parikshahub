import { createPool } from '../shared/db.js';
import { connectBroker } from '../shared/messaging.js';
import { confirm, queueMoves, queueResults, reserveSlot, sendDue, type Channel, type Moved, type Published } from './dispatch.js';
import { httpVendor } from './vendor-http.js';

const pool = createPool();
const vendor = httpVendor(process.env.VENDOR_URL!);
const broker = await connectBroker(process.env.AMQP_URL!);
broker.conn.on('close', () => process.exit(1));
await broker.consume('notify.results', async (e) => queueResults(pool, e.payload as Published));
await broker.consume('notify.moves', async (e) => queueMoves(pool, e.payload as Moved));

const sleep = (s: number) => new Promise((r) => setTimeout(r, s * 1000));
const perSecond: Record<Channel, number> = { sms: Number(process.env.SMS_PER_SECOND ?? 90), whatsapp: 50 };
const window: Record<Channel, number> = {
  sms: Number(process.env.SMS_CONFIRM_SECONDS ?? 10),
  whatsapp: Number(process.env.WHATSAPP_CONFIRM_SECONDS ?? 60),
};

async function loop(what: string, step: () => Promise<unknown>) {
  for (;;) {
    try { await step(); } catch (e) { console.error(JSON.stringify({ what, error: String(e) })); await sleep(2); }
  }
}
for (const channel of ['sms', 'whatsapp'] as const) {
  void loop(`send ${channel}`, async () => {
    await sleep(await reserveSlot(pool, channel));
    const r = await sendDue(pool, vendor, channel, perSecond[channel]);
    if (r.claimed) console.log(JSON.stringify({ channel, ...r }));
    else await sleep(1);
  });
  void loop(`confirm ${channel}`, async () => {
    await confirm(pool, vendor, channel, window[channel]);
    await sleep(1);
  });
}

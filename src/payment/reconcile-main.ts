import { createPool } from '../shared/db.js';
import { reconcileOnce } from './reconcile.js';

const pool = createPool();
const gateway = process.env.GATEWAY_URL!;
const age = Number(process.env.RECONCILE_AFTER_SECONDS ?? 10);

for (;;) {
  try {
    const n = await reconcileOnce(pool, async (id) => {
      const r = await fetch(`${gateway}/status/${id}`, { signal: AbortSignal.timeout(2000) });
      if (!r.ok) throw new Error(`status ${r.status}`);
      return (await r.json() as { status: 'SUCCESS' | 'UNKNOWN' }).status;
    }, age);
    if (n) console.log(JSON.stringify({ reconciled: n }));
  } catch (e) {
    console.error(e);
  }
  await new Promise((r) => setTimeout(r, 3000));
}

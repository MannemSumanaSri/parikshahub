import type { Vendor } from './dispatch.js';

export function httpVendor(base: string): Vendor {
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(3000) });
  return {
    async send(channel, id, to, text) {
      try {
        const r = await post(`/${channel}/send`, { id, to, text });
        if (r.ok) return 'accepted';
        return r.status === 429 || r.status === 503 ? 'rejected' : 'unknown';
      } catch (e) {
        // Refused connections never reached the vendor. A timeout might have.
        const code = (e as { cause?: { code?: string } }).cause?.code;
        return code === 'ECONNREFUSED' || code === 'ENOTFOUND' ? 'rejected' : 'unknown';
      }
    },
    async delivered(channel, ids) {
      const r = await post(`/${channel}/status`, { ids });
      if (!r.ok) throw new Error(`status ${r.status}`);
      return (await r.json() as { delivered: string[] }).delivered;
    },
  };
}

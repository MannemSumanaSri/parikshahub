/** Scanning hub simulator. `breakAfter` drops the connection after that many chunks. */
import { createHash } from 'node:crypto';

export type Scan = { shift: number; rollNo: string; image: Buffer };

export async function uploadSheet(base: string, hubId: string, s: Scan, breakAfter?: number) {
  const post = async <T>(path: string, body: unknown) => {
    const r = await fetch(`${base}${path}`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { code: r.status, body: await r.json() as T };
  };
  const start = await post<{ status: string; uploadId: string; chunkSize: number; received: number[] }>(
    '/uploads', { shift: s.shift, rollNo: s.rollNo, size: s.image.length,
      sha256: createHash('sha256').update(s.image).digest('hex') });
  if (start.code !== 200) throw new Error(`start failed ${start.code}`);
  if (start.body.status === 'STORED') return { status: 'DUPLICATE', sent: 0, skipped: 0 };

  const { uploadId, chunkSize, received } = start.body;
  let sent = 0;
  for (let n = 0; n * chunkSize < s.image.length; n++) {
    if (received.includes(n)) continue;
    if (breakAfter !== undefined && sent === breakAfter) return { status: 'BROKEN', sent, skipped: received.length };
    const r = await fetch(`${base}/uploads/${uploadId}/chunks/${n}`, { method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: new Uint8Array(s.image.subarray(n * chunkSize, (n + 1) * chunkSize)) });
    if (!r.ok) throw new Error(`chunk ${n} failed ${r.status}`);
    sent++;
  }
  const done = await post<{ status: string }>(`/uploads/${uploadId}/complete`, { hubId });
  return { status: done.body.status, sent, skipped: received.length };
}

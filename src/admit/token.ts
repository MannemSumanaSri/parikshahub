import { createHmac, timingSafeEqual } from 'node:crypto';

const mac = (body: string, secret: string) => createHmac('sha256', secret).update(body).digest('base64url');

/** The token names one exact card: release, applicant and photo version. */
export function makeToken(releaseNo: number, applicantId: string, secret: string, version = 0) {
  const body = Buffer.from(JSON.stringify([releaseNo, applicantId, version])).toString('base64url');
  return `${body}.${mac(body, secret)}`;
}

export function readToken(token: string, secret: string) {
  const [body, given] = token.split('.');
  if (!body || !given) return null;
  const a = Buffer.from(given), b = Buffer.from(mac(body, secret));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const [releaseNo, applicantId, version] =
    JSON.parse(Buffer.from(body, 'base64url').toString()) as [number, string, number];
  return { releaseNo, applicantId, version: version ?? 0 };
}

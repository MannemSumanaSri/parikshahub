import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';

export type Role = 'staff' | 'hub' | 'candidate';
export type Session = { sub: string; role: Role; exp: number };
const mac = (body: string, secret: string) => createHmac('sha256', secret).update(body).digest('base64url');

export function issue(sub: string, role: Role, secret: string, ttlSeconds = 8 * 3600) {
  const body = Buffer.from(JSON.stringify({ sub, role, exp: Math.floor(Date.now() / 1000) + ttlSeconds }))
    .toString('base64url');
  return `${body}.${mac(body, secret)}`;
}

export function verify(token: string, secret: string): Session | null {
  const [body, given] = token.split('.');
  if (!body || !given) return null;
  const a = Buffer.from(given), b = Buffer.from(mac(body, secret));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const s = JSON.parse(Buffer.from(body, 'base64url').toString()) as Session;
  return s.exp > Date.now() / 1000 ? s : null;
}

export type Rule = {
  method: string; path: RegExp; allow: 'public' | Role[];
  /** Who owns the resource. A candidate gets in only if this is their own id. */
  owner?: (m: RegExpMatchArray) => string | undefined;
};

/**
 * One policy table per service. Anything not listed is staff only.
 * Also gives every request a correlation id and logs it.
 */
export function guard(secret: string, rules: Rule[]): RequestHandler {
  return (req, res, next) => {
    const id = req.header('x-correlation-id') ?? randomUUID();
    req.headers['x-correlation-id'] = id;
    res.setHeader('x-correlation-id', id);
    if (req.method !== 'GET')
      console.log(JSON.stringify({ correlationId: id, method: req.method, path: req.path }));

    let match: RegExpMatchArray | null = null;
    const rule = rules.find((r) => r.method === req.method && (match = req.path.match(r.path)));
    if (rule?.allow === 'public') return next();
    const s = verify(req.header('authorization')?.replace(/^Bearer /, '') ?? '', secret);
    if (!s) return void res.status(401).json({ error: 'login required' });
    if (s.role === 'staff') return next();
    const allowed = rule && (rule.allow as Role[]).includes(s.role)
      && (s.role !== 'candidate' || rule.owner?.(match!) === s.sub);
    if (!allowed) return void res.status(403).json({ error: 'not allowed' });
    next();
  };
}

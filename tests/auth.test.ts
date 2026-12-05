import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { guard, issue } from '../src/shared/auth.js';

const app = express();
app.use(guard('s', [
  { method: 'GET', path: /^\/results\/([^/]+)$/, allow: ['candidate'], owner: (m) => m[1] },
  { method: 'POST', path: /^\/uploads$/, allow: ['hub'] },
]));
app.use((_req, res) => void res.sendStatus(200));
const server = app.listen(0);
after(() => server.close());

const call = async (path: string, token?: string, method = 'GET') =>
  (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`,
    { method, headers: token ? { authorization: `Bearer ${token}` } : {} })).status;

test('invariant 10: no one reads another candidate, and unlisted routes are staff only', async () => {
  const me = issue('a1', 'candidate', 's'), hub = issue('h', 'hub', 's'), staff = issue('x', 'staff', 's');
  assert.equal(await call('/results/a1'), 401);
  assert.equal(await call('/results/a1', me), 200);
  assert.equal(await call('/results/a2', me), 403);
  assert.equal(await call('/Results/a2', me), 403);
  assert.equal(await call('/results/a1', hub), 403);
  assert.equal(await call('/uploads', hub, 'POST'), 200);
  assert.equal(await call('/uploads', me, 'POST'), 403);
  assert.equal(await call('/runs', me), 403);
  assert.equal(await call('/runs', staff), 200);
  assert.equal(await call('/runs', issue('x', 'staff', 'wrong')), 401);
  assert.equal(await call('/runs', issue('x', 'staff', 's', -1)), 401);
});

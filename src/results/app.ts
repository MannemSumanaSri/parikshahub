import express from 'express';
import { issue, type Role } from '../shared/auth.js';
import type { Result } from './store.js';

/** Demo accounts only. Candidates log in with their roll number as the user name. */
function account(username: string, password: string): Role | null {
  if (username === 'staff') return password === 'staff-demo' ? 'staff' : null;
  if (username === 'hub1') return password === 'hub-demo' ? 'hub' : null;
  return /^[\w-]{1,64}$/.test(username) && password === 'candidate-demo' ? 'candidate' : null;
}

export function createApp(lookup: (shift: number, rollNo: string) => Promise<Result | null>, secret: string) {
  const app = express();
  app.use(express.json());
  app.post('/login', (req, res) => {
    const { username, password } = req.body ?? {};
    const role = typeof username === 'string' && typeof password === 'string' ? account(username, password) : null;
    if (!role) return res.status(401).json({ error: 'wrong user name or password' });
    res.json({ role, token: issue(username, role, secret) });
  });
  app.get('/results/:shift/:rollNo', async (req, res) => {
    const r = await lookup(Number(req.params.shift) || 0, req.params.rollNo);
    if (!r) return res.status(404).json({ error: 'no published result' });
    res.json(r);
  });
  return app;
}

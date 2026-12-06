import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

async function call(token, service, path, opts = {}) {
  const res = await fetch(`/api/${service}${path}`, {
    ...opts,
    headers: { ...(opts.body ? { 'content-type': 'application/json' } : {}), authorization: `Bearer ${token}` },
  });
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('json') ? await res.json() : null;
  return { status: res.status, data, res };
}

function Out({ value }) {
  return value ? <pre>{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre> : null;
}

function Login({ onLogin }) {
  const [u, setU] = useState('staff');
  const [p, setP] = useState('staff-demo');
  const [err, setErr] = useState('');
  const go = async (e) => {
    e.preventDefault();
    const r = await fetch('/api/results/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) });
    const d = await r.json();
    if (!r.ok) return setErr(d.error);
    onLogin({ user: u, ...d });
  };
  return (
    <form onSubmit={go} className="card">
      <h2>Sign in</h2>
      <p className="hint">Demo logins: staff / staff-demo, hub1 / hub-demo, candidate: any roll number / candidate-demo</p>
      <label>User name<input value={u} onChange={(e) => setU(e.target.value)} /></label>
      <label>Password<input type="password" value={p} onChange={(e) => setP(e.target.value)} /></label>
      <button>Sign in</button>
      {err && <p className="err">{err}</p>}
    </form>
  );
}

function Candidate({ s }) {
  const [shift, setShift] = useState('1');
  const [applicant, setApplicant] = useState(s.user);
  const [result, setResult] = useState(null);
  const [card, setCard] = useState(null);
  const [pay, setPay] = useState(null);
  const lookup = async () => setResult((await call(s.token, 'results', `/results/${shift}/${encodeURIComponent(s.user)}`)).data);
  const getCard = async () => setCard((await call(s.token, 'admit', `/applicants/${encodeURIComponent(applicant)}/card`)).data);
  const download = async () => {
    const r = await call(s.token, 'admit', card.download);
    if (!r.res.ok) return setCard({ error: `download failed (${r.status})` });
    const url = URL.createObjectURL(await r.res.blob());
    window.open(url);
  };
  const doPay = async () => setPay((await call(s.token, 'payment', `/applications/${encodeURIComponent(applicant)}/pay`, { method: 'POST' })).data);
  return (
    <>
      <div className="card"><h3>Fee</h3>
        <label>Application id<input value={applicant} onChange={(e) => setApplicant(e.target.value)} /></label>
        <button onClick={doPay}>Pay fee</button><Out value={pay} /></div>
      <div className="card"><h3>Admit card</h3>
        <button onClick={getCard}>Check my card</button>
        {card?.download && <button onClick={download}>Download PDF</button>}<Out value={card} /></div>
      <div className="card"><h3>Result</h3>
        <label>Shift<select value={shift} onChange={(e) => setShift(e.target.value)}><option>1</option><option>2</option><option>3</option></select></label>
        <button onClick={lookup}>Show my result</button><Out value={result} /></div>
    </>
  );
}

function Staff({ s }) {
  const [out, setOut] = useState(null);
  const [runId, setRunId] = useState('');
  const [prefix, setPrefix] = useState('');
  const show = async (p) => setOut((await p).data);
  return (
    <>
      <div className="card"><h3>Seat allocation</h3>
        <button onClick={() => show(call(s.token, 'allocation', '/demo/seed', { method: 'POST', body: JSON.stringify({ applicants: 1000, seed: 1 }) }))}>Seed 1,000 demo applicants</button>
        <button onClick={async () => { const r = await call(s.token, 'allocation', '/runs', { method: 'POST' }); setRunId(r.data?.runId ?? ''); setOut(r.data); }}>Start run</button>
        <label>Run id<input value={runId} onChange={(e) => setRunId(e.target.value)} /></label>
        <button onClick={() => show(call(s.token, 'allocation', `/runs/${runId}`))}>Run state</button>
        <button onClick={() => show(call(s.token, 'allocation', `/runs/${runId}/release`, { method: 'POST' }))}>Release seats</button></div>
      <div className="card"><h3>Scoring and notifications</h3>
        <label>Roll prefix<input value={prefix} onChange={(e) => setPrefix(e.target.value)} /></label>
        <button onClick={() => show(call(s.token, 'scoring', `/summary?prefix=${encodeURIComponent(prefix)}`))}>Sheet summary</button>
        <button onClick={() => show(call(s.token, 'notify', `/report?prefix=${encodeURIComponent(prefix)}`))}>Notification report</button></div>
      <Out value={out} />
    </>
  );
}

function Hub({ s }) {
  const [shift, setShift] = useState('1');
  const [roll, setRoll] = useState('');
  const [file, setFile] = useState(null);
  const [log, setLog] = useState('');
  const send = async () => {
    if (!file || !roll) return setLog('Choose a roll number and a file.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
    const start = await call(s.token, 'scoring', '/uploads', { method: 'POST', body: JSON.stringify({ shift: Number(shift), rollNo: roll, sha256: sha, size: bytes.length }) });
    if (start.data?.status === 'STORED') return setLog('Already stored.');
    if (!start.data?.uploadId) return setLog(JSON.stringify(start.data));
    const { uploadId, chunkSize, received } = start.data;
    for (let n = 0; n * chunkSize < bytes.length; n++) {
      if (received.includes(n)) continue;
      await fetch(`/api/scoring/uploads/${uploadId}/chunks/${n}`, { method: 'PUT', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/octet-stream' }, body: bytes.slice(n * chunkSize, (n + 1) * chunkSize) });
      setLog(`Sent chunk ${n}`);
    }
    const done = await call(s.token, 'scoring', `/uploads/${uploadId}/complete`, { method: 'POST', body: JSON.stringify({ hubId: s.user }) });
    setLog(`Finished: ${done.data?.status}`);
  };
  return (
    <div className="card"><h3>Upload a scanned answer sheet</h3>
      <label>Shift<select value={shift} onChange={(e) => setShift(e.target.value)}><option>1</option><option>2</option><option>3</option></select></label>
      <label>Roll number<input value={roll} onChange={(e) => setRoll(e.target.value)} /></label>
      <label>Sheet file (up to 2 MB)<input type="file" onChange={(e) => setFile(e.target.files[0])} /></label>
      <button onClick={send}>Upload</button><Out value={log} /></div>
  );
}

function App() {
  const [s, setS] = useState(null);
  return (
    <main>
      <header><h1>ParikshaHub</h1>{s && <span>{s.user} ({s.role}) <button onClick={() => setS(null)}>Sign out</button></span>}</header>
      {!s ? <Login onLogin={setS} /> : s.role === 'candidate' ? <Candidate s={s} /> : s.role === 'hub' ? <Hub s={s} /> : <Staff s={s} />}
    </main>
  );
}
createRoot(document.getElementById('root')).render(<App />);

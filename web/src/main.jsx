import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One helper for every request. The browser talks to this page only; nginx forwards /api/<service>/ to the service.
async function call(token, service, path, opts = {}) {
  const res = await fetch(`/api/${service}${path}`, {
    ...opts,
    headers: { ...(opts.body && typeof opts.body === 'string' ? { 'content-type': 'application/json' } : {}), authorization: `Bearer ${token}`, ...opts.headers },
  });
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('json') ? await res.json().catch(() => null) : null;
  return { status: res.status, ok: res.ok, data, res };
}

const explain = (r) => r.status === 401 ? 'You are not signed in.'
  : r.status === 403 ? 'Not allowed: a candidate can only use their own number (the one they signed in with).'
  : r.status === 404 ? 'Nothing found yet.' : r.status === 409 ? 'Refused: ' + JSON.stringify(r.data) : `Error ${r.status}`;

function Panel({ title, help, children }) {
  return <section className="card"><h3>{title}</h3>{help && <p className="help">{help}</p>}{children}</section>;
}
function Field({ label, children }) { return <label>{label}{children}</label>; }
function Show({ value, bad }) {
  if (value == null || value === '') return null;
  return <pre className={bad ? 'bad' : ''}>{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>;
}
function Pill({ ok, children }) { return <span className={`pill ${ok ? 'ok' : 'wait'}`}>{children}</span>; }

function Login({ onLogin }) {
  const [u, setU] = useState('staff');
  const [p, setP] = useState('staff-demo');
  const [err, setErr] = useState('');
  const go = async (e) => {
    e.preventDefault();
    const r = await fetch('/api/results/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return setErr('Wrong user name or password');
    onLogin({ user: u, ...d });
  };
  const fill = (a, b) => (e) => { e.preventDefault(); setU(a); setP(b); };
  return (
    <form onSubmit={go} className="card">
      <h2>Sign in</h2>
      <p className="help">Pick a demo account, then press Sign in. Each role sees different screens.</p>
      <p><a href="#" onClick={fill('staff', 'staff-demo')}>Staff</a> · <a href="#" onClick={fill('hub1', 'hub-demo')}>Scanning hub</a> · <a href="#" onClick={fill('1234', 'candidate-demo')}>Candidate (roll no. 1234)</a></p>
      <Field label="User name"><input value={u} onChange={(e) => setU(e.target.value)} /></Field>
      <Field label="Password"><input type="password" value={p} onChange={(e) => setP(e.target.value)} /></Field>
      <button>Sign in</button>
      {err && <p className="err">{err}</p>}
    </form>
  );
}

function Fee({ s }) {
  const [id, setId] = useState(s.user);
  const [steps, setSteps] = useState([]);
  const [busy, setBusy] = useState(false);
  const pay = async () => {
    setBusy(true); setSteps(['Sending your payment to the payment gateway…']);
    const r = await call(s.token, 'payment', `/applications/${encodeURIComponent(id)}/pay`, { method: 'POST' });
    if (!r.ok) { setSteps([explain(r)]); return setBusy(false); }
    setSteps((x) => [...x, 'The gateway has the order. Waiting for its confirmation (the simulator replies by itself within a second or two)…']);
    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      const p = await call(s.token, 'payment', `/applications/${encodeURIComponent(id)}/payments`);
      if (p.data?.payments?.[0]?.status === 'PAID') {
        setSteps((x) => [...x, `PAID. Order ${p.data.payments[0].orderId}. You will not be charged again, however often you press the button.`]);
        return setBusy(false);
      }
    }
    setSteps((x) => [...x, 'Still pending. The platform keeps checking with the gateway and will mark it paid when it confirms. Press the button again to look.']);
    setBusy(false);
  };
  return (
    <Panel title="1. Pay the exam fee" help="There is no card form here: the payment gateway is a built-in simulator that approves the payment automatically. The page sends the payment, then waits for the gateway's confirmation.">
      <Field label="Application number (must be your own)"><input value={id} onChange={(e) => setId(e.target.value)} /></Field>
      <button onClick={pay} disabled={busy}>Pay fee</button>
      {steps.map((t, i) => <p key={i} className={t.startsWith('PAID') ? 'good' : ''}>{t}</p>)}
    </Panel>
  );
}

function Card({ s }) {
  const [info, setInfo] = useState(null);
  const [msg, setMsg] = useState('');
  const check = async () => {
    const r = await call(s.token, 'admit', `/applicants/${encodeURIComponent(s.user)}/card`);
    setInfo(r.ok ? r.data : null); setMsg(r.ok ? '' : r.status === 404 ? 'No admit card yet. Staff have not released seats, or yours is still waiting in the queue.' : explain(r));
  };
  const download = async () => {
    const r = await call(s.token, 'admit', info.download);
    if (!r.ok) return setMsg(r.status === 410 ? 'This card has been replaced. Check again for the new one.' : explain(r));
    window.open(URL.createObjectURL(await r.res.blob()));
  };
  const photo = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const r = await call(s.token, 'admit', `/applicants/${encodeURIComponent(s.user)}/photo`, { method: 'PUT', body: f, headers: { 'content-type': f.type } });
    setMsg(r.ok ? 'Photo accepted. Only your card is made again; your old card stops being valid. Press "Check my card" in a few seconds.' : r.status === 400 ? 'Use a PNG or JPEG.' : r.status === 413 ? 'Photo must be under 200 KB.' : explain(r));
  };
  return (
    <Panel title="2. Admit card" help="After staff allocate centres and release seats, a background worker makes a PDF for each candidate. Check here whether yours is ready.">
      <button onClick={check}>Check my card</button>
      {info && <p>Status: <Pill ok={info.status === 'READY'}>{info.status}</Pill> {info.status !== 'READY' && ' (still being made)'}</p>}
      {info?.download && <button onClick={download}>Download PDF</button>}
      <Field label="Change my photo (PNG or JPEG, under 200 KB)"><input type="file" accept="image/png,image/jpeg" onChange={photo} /></Field>
      {msg && <p>{msg}</p>}
    </Panel>
  );
}

function Result({ s }) {
  const [shift, setShift] = useState('1');
  const [r, setR] = useState(null);
  const [msg, setMsg] = useState('');
  const look = async () => {
    const x = await call(s.token, 'results', `/results/${shift}/${encodeURIComponent(s.user)}`);
    if (x.ok) { setR(x.data); setMsg(''); } else { setR(null); setMsg(x.status === 404 ? 'No result is published for you yet.' : explain(x)); }
  };
  return (
    <Panel title="3. My result" help="Results appear only after staff publish them at the announced time. Corrections are published as new numbered revisions and the history is kept.">
      <Field label="My shift"><select value={shift} onChange={(e) => setShift(e.target.value)}><option>1</option><option>2</option><option>3</option></select></Field>
      <button onClick={look}>Show my result</button>
      {msg && <p>{msg}</p>}
      {r && <><p>Revision {r.revision}: raw marks <b>{r.raw}</b>, normalised marks <b>{r.normalised}</b></p><p className="help">{r.reason}</p>
        <table><thead><tr><th>Revision</th><th>Raw</th><th>Normalised</th><th>Why</th></tr></thead>
          <tbody>{r.history.map((h) => <tr key={h.revision}><td>{h.revision}</td><td>{h.raw}</td><td>{h.normalised}</td><td>{h.reason}</td></tr>)}</tbody></table></>}
    </Panel>
  );
}

function Objection({ s }) {
  const [shift, setShift] = useState('1');
  const [q, setQ] = useState('1');
  const [list, setList] = useState([]);
  const [msg, setMsg] = useState('');
  const load = async () => { const r = await call(s.token, 'payment', `/applicants/${encodeURIComponent(s.user)}/objections`); setList(r.data?.objections ?? []); };
  const file = async () => {
    const r = await call(s.token, 'payment', `/applicants/${encodeURIComponent(s.user)}/objections`, { method: 'POST', body: JSON.stringify({ shift: Number(shift), question: Number(q) }) });
    setMsg(r.ok ? 'Objection filed; the 100 rupee fee is being paid. If experts uphold it, the fee is refunded once.' : 'Choose a question from 1 to 150.');
    await sleep(1500); load();
  };
  return (
    <Panel title="4. Object to an answer key question" help="Costs 100 rupees (paid through the same simulated gateway). If the experts uphold the objection, the fee is refunded exactly once.">
      <Field label="Shift"><select value={shift} onChange={(e) => setShift(e.target.value)}><option>1</option><option>2</option><option>3</option></select></Field>
      <Field label="Question number (1 to 150)"><input type="number" min="1" max="150" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
      <button onClick={file}>File objection</button> <button onClick={load}>Refresh my objections</button>
      {msg && <p>{msg}</p>}
      {list.length > 0 && <table><thead><tr><th>Shift</th><th>Question</th><th>Payment</th><th>Decision</th><th>Refund</th></tr></thead>
        <tbody>{list.map((o) => <tr key={o.objectionId}><td>{o.shift}</td><td>{o.question}</td><td>{o.status}</td><td>{o.decision ?? 'waiting'}</td><td>{o.refund ?? '-'}</td></tr>)}</tbody></table>}
    </Panel>
  );
}


function Staff({ s }) {
  const [outputs, setOutputs] = useState({});
  const [runId, setRunId] = useState('');
  const [releaseNo, setReleaseNo] = useState('');
  const [applicants, setApplicants] = useState('1000');
  const [centre, setCentre] = useState('c000');
  const [prefix, setPrefix] = useState('');
  const [dec, setDec] = useState({
    shift: '1',
    question: '1',
    outcome: 'UPHELD'
  });

  const show = (key, value) => {
    setOutputs((prev) => ({ ...prev, [key]: value }));
  };

  const go = async (key, service, path, opts) => {
    show(key, 'Processing...');
    try {
      const r = await call(s.token, service, path, opts);
      const result = r.ok
        ? r.data
        : `${explain(r)} ${r.data ? JSON.stringify(r.data) : ''}`;

      show(key, result);
      return r;
    } catch (err) {
      show(key, `Request failed: ${err.message}`);
      return { ok: false };
    }
  };

  const post = (key, service, path, body) =>
    go(key, service, path, {
      method: 'POST',
      body: body && JSON.stringify(body)
    });

  const watchRun = async (id) => {
    show('allocation', 'Allocation is running...');

    for (let i = 0; i < 60; i++) {
      await sleep(1000);

      const r = await call(s.token, 'allocation', `/runs/${id}`);

      if (!r.ok) {
        show('allocation', `Error: ${explain(r)}`);
        return;
      }

      show('allocation', r.data);

      if (r.data?.status === 'DONE') return;
      if (r.data?.status === 'FAILED') return;
    }

    show('allocation', 'Allocation is still running. Check the run state again.');
  };

  return (
    <>
      <Panel title="1. Demo data"
        help="Creates fake applicants and exam centres to work with. This replaces any earlier demo data in the allocation service.">

        <Field label="Number of applicants">
          <input value={applicants}
            onChange={(e) => setApplicants(e.target.value)} />
        </Field>

        <button onClick={() =>
          post('demo', 'allocation', '/demo/seed', {
            applicants: Number(applicants),
            seed: 1
          })}>
          Create demo applicants and centres
        </button>

        <Show value={outputs.demo} bad={typeof outputs.demo === 'string' && outputs.demo.startsWith('Error')} />
      </Panel>

      <Panel title="2. Allocate seats and release admit cards"
        help="Start a run, wait until it says DONE, then release seats. Background workers generate the PDFs.">

        <button onClick={async () => {
          const r = await post('allocation', 'allocation', '/runs');
          if (r.ok) {
            setRunId(r.data.runId);
            show('allocation', r.data);
            watchRun(r.data.runId);
          }
        }}>
          Start allocation run
        </button>

        <Field label="Run id">
          <input value={runId} onChange={(e) => setRunId(e.target.value)} />
        </Field>

        <button onClick={() =>
          go('allocation', 'allocation', `/runs/${runId}`)}>
          Show run state
        </button>

        <button onClick={async () => {
          const r = await post('release', 'allocation', `/runs/${runId}/release`);
          if (r.ok) setReleaseNo(String(r.data.releaseNo));
        }}>
          Release seats
        </button>

        <Field label="Release number">
          <input value={releaseNo}
            onChange={(e) => setReleaseNo(e.target.value)} />
        </Field>

        <button onClick={() =>
          go('progress', 'admit', `/releases/${releaseNo}/progress`)}>
          How many cards are ready?
        </button>

        <Show value={outputs.allocation} />
        <Show value={outputs.release} />
        <Show value={outputs.progress} />
      </Panel>

      <Panel title="3. Cancel an exam centre"
        help="Moves only the candidates of that centre to other centres and reissues their cards.">

        <Field label="Centre id (for example c000)">
          <input value={centre} onChange={(e) => setCentre(e.target.value)} />
        </Field>

        <button onClick={async () => {
          const r = await post('cancel', 'allocation', `/centres/${centre}/cancel`);
          if (r.ok && r.data?.runId) {
            setRunId(r.data.runId);
            watchRun(r.data.runId);
          }
        }}>
          Cancel centre
        </button>

        <Show value={outputs.cancel} />
      </Panel>

      <Panel title="4. Objections"
        help="Experts decide each question once. Upheld: every paid objection to it is refunded exactly once.">

        <Field label="Shift">
          <select value={dec.shift}
            onChange={(e) => setDec({ ...dec, shift: e.target.value })}>
            <option>1</option><option>2</option><option>3</option>
          </select>
        </Field>

        <Field label="Question">
          <input value={dec.question}
            onChange={(e) => setDec({ ...dec, question: e.target.value })} />
        </Field>

        <Field label="Decision">
          <select value={dec.outcome}
            onChange={(e) => setDec({ ...dec, outcome: e.target.value })}>
            <option>UPHELD</option>
            <option>REJECTED</option>
          </select>
        </Field>

        <button onClick={() =>
          post('decision', 'payment', '/objections/decisions', {
            shift: Number(dec.shift),
            question: Number(dec.question),
            outcome: dec.outcome
          })}>
          Record decision
        </button>

        <Show value={outputs.decision} />
      </Panel>

      <Panel title="5. Reports"
        help="Counts for roll numbers or applicant ids that start with the text below (leave empty for all).">

        <Field label="Starts with">
          <input value={prefix}
            onChange={(e) => setPrefix(e.target.value)} />
        </Field>

        <button onClick={() =>
          go('scores', 'scoring', `/summary?prefix=${encodeURIComponent(prefix)}`)}>
          Answer sheets and scores
        </button>

        <Show value={outputs.scores} />

        <button onClick={() =>
          go('notify', 'notify', `/report?prefix=${encodeURIComponent(prefix)}`)}>
          SMS / WhatsApp delivery
        </button>

        <Show value={outputs.notify} />

        <button onClick={() =>
          go('refunds', 'payment', `/objections/summary?prefix=${encodeURIComponent(prefix)}`)}>
          Objections and refunds
        </button>

        <Show value={outputs.refunds} />
      </Panel>
    </>
  );
}


function Hub({ s }) {
  const [shift, setShift] = useState('1');
  const [roll, setRoll] = useState('');
  const [file, setFile] = useState(null);
  const [log, setLog] = useState('');
  const send = async () => {
    if (!file || !roll) return setLog('Enter a roll number and choose a file.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
    const start = await call(s.token, 'scoring', '/uploads', { method: 'POST', body: JSON.stringify({ shift: Number(shift), rollNo: roll, sha256: sha, size: bytes.length }) });
    if (start.data?.status === 'STORED') return setLog('This sheet is already stored. Nothing to send.');
    if (!start.data?.uploadId) return setLog('Refused: ' + JSON.stringify(start.data));
    const { uploadId, chunkSize, received } = start.data;
    const total = Math.ceil(bytes.length / chunkSize);
    for (let n = 0; n < total; n++) {
      if (received.includes(n)) continue;
      await fetch(`/api/scoring/uploads/${uploadId}/chunks/${n}`, { method: 'PUT', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/octet-stream' }, body: bytes.slice(n * chunkSize, (n + 1) * chunkSize) });
      setLog(`Sent part ${n + 1} of ${total}`);
    }
    const done = await call(s.token, 'scoring', `/uploads/${uploadId}/complete`, { method: 'POST', body: JSON.stringify({ hubId: s.user }) });
    setLog(`Finished: ${done.data?.status}`);
  };
  return (
    <Panel title="Upload a scanned answer sheet" help="The sheet is sent in small parts, so a broken connection can resume without starting again. Sending the same sheet twice is safe. Real sheets use the platform's sheet format; the scenario runner generates valid ones.">
      <Field label="Shift"><select value={shift} onChange={(e) => setShift(e.target.value)}><option>1</option><option>2</option><option>3</option></select></Field>
      <Field label="Roll number"><input value={roll} onChange={(e) => setRoll(e.target.value)} /></Field>
      <Field label="Sheet file (up to 2 MB)"><input type="file" onChange={(e) => setFile(e.target.files[0])} /></Field>
      <button onClick={send}>Upload</button><Show value={log} />
    </Panel>
  );
}

function App() {
  const [s, setS] = useState(null);
  return (
    <main>
      <header><h1>ParikshaHub</h1>{s && <span>{s.user} <Pill ok>{s.role}</Pill> <button onClick={() => setS(null)}>Sign out</button></span>}</header>
      {!s ? <Login onLogin={setS} />
        : s.role === 'candidate' ? <><Fee s={s} /><Card s={s} /><Result s={s} /><Objection s={s} /></>
        : s.role === 'hub' ? <Hub s={s} /> : <Staff s={s} />}
    </main>
  );
}
createRoot(document.getElementById('root')).render(<App />);

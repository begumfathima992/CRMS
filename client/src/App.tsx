import { FormEvent, ReactNode, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';

type Role = 'admin' | 'support_worker' | 'safeguarding_lead';
type User = { id: number | string; name: string; email: string; role: Role; workerId?: string };
type Worker = { id: number | string; name: string; worker_id: string };
type CaseRecord = Record<string, unknown> & {
  id: number | string;
  case_id: string;
  status: string;
  source: string;
  name?: string;
  worker_id?: number | string;
};
type Row = Record<string, unknown> & { id?: number | string };

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(`/api${path}`, { ...init, headers, credentials: 'include' });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string; requestId?: string };
    const requestId = body.requestId ?? response.headers.get('X-Request-ID');
    const message = body.error ?? `Request failed (${response.status}).`;
    throw new Error(requestId ? `${message} (Request ID: ${requestId})` : message);
  }
  if (response.status === 204) return undefined as T;
  const type = response.headers.get('content-type') ?? '';
  return (type.includes('application/json') ? response.json() : response.blob()) as Promise<T>;
}

const send = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function useNotice() {
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  return {
    notice,
    error,
    clear: () => { setNotice(''); setError(''); },
    succeed: (message: string) => { setError(''); setNotice(message); },
    fail: (reason: unknown) => { setNotice(''); setError(reason instanceof Error ? reason.message : String(reason)); },
  };
}

function Messages({ notice, error }: { notice: string; error: string }) {
  return <>{notice && <p className="notice" role="status">{notice}</p>}{error && <p className="error" role="alert">{error}</p>}</>;
}

function Login({ onLogin }: { onLogin: (user: User) => void }) {
  const message = useNotice();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    message.clear();
    try {
      const result = await api<{ user: User }>('/auth/login', send('POST', { email, password }));
      onLogin(result.user);
    } catch (reason) {
      message.fail(reason);
    } finally {
      setBusy(false);
    }
  };
  return <main className="login-page">
    <form className="card login-card" onSubmit={submit}>
      <div className="brand-mark">CR</div>
      <p className="eyebrow">COMMUNITY RISE · CHARITY 1220618</p>
      <h1>Sign in to CRMS</h1>
      <p>Use your work email and password. Your session expires after 30 minutes of inactivity.</p>
      <Messages {...message} />
      <label>Email address<input type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
      <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
      <button disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
  </main>;
}

function Shell({ user, onLogout, children }: { user: User; onLogout: () => void; children: ReactNode }) {
  return <div className="app-shell">
    <header className="topbar">
      <Link to="/" className="brand"><span className="brand-mark small">CR</span><span>Community Rise <small>CRMS</small></span></Link>
      <div className="user-area"><span>{user.name} · {user.role.replaceAll('_', ' ')}</span><button className="secondary small-button" onClick={onLogout}>Sign out</button></div>
    </header>
    <div className="body-layout">
      <nav className="sidebar" aria-label="Main navigation">
        <Link to="/">Dashboard</Link>
        {user.role !== 'safeguarding_lead' && <Link to="/cases">Cases</Link>}
        {user.role === 'admin' && <><Link to="/users">Support workers</Link><Link to="/certificates">Certificates</Link><Link to="/reports">Reports</Link><Link to="/audit">Audit log</Link><Link to="/settings">Settings &amp; retention</Link></>}
        {user.role === 'safeguarding_lead' && <Link to="/safeguarding">Restricted safeguarding records</Link>}
      </nav>
      <main className="content">{children}</main>
    </div>
    <footer>Community Rise · Registered charity no. 1220618 · Handle personal information with care</footer>
  </div>;
}

function Dashboard() {
  const message = useNotice();
  const [stats, setStats] = useState<{ openCases: number; reviewsDueThisWeek: number; noContact30Days: number }>();
  useEffect(() => { api<typeof stats>('/dashboard').then((value) => setStats(value)).catch(message.fail); }, []);
  return <section>
    <PageTitle title="Dashboard" subtitle="Your current caseload and upcoming actions." />
    <Messages {...message} />
    <div className="stats-grid">
      <Stat label="Open cases" value={stats?.openCases ?? '—'} />
      <Stat label="Reviews due this week" value={stats?.reviewsDueThisWeek ?? '—'} />
      <Stat label="No contact in 30 days" value={stats?.noContact30Days ?? '—'} />
    </div>
    <div className="card">
      <h2>Work safely</h2>
      <p>Record only what is needed to provide support. Don’t record detailed abuse histories, diagnoses or immigration documents here.</p>
      <Link className="button-link" to="/cases">Open case list</Link>
    </div>
  </section>;
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return <div className="card stat"><span>{label}</span><strong>{value}</strong></div>;
}

function PageTitle({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return <div className="page-title"><div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{action}</div>;
}

function Cases() {
  const message = useNotice();
  const [rows, setRows] = useState<CaseRecord[]>([]);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [worker, setWorker] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => { api<Worker[]>('/workers').then(setWorkers).catch(message.fail); }, []);
  useEffect(() => {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    if (status) params.set('status', status);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (worker) params.set('worker', worker);
    api<CaseRecord[]>(`/cases?${params}`).then(setRows).catch(message.fail);
  }, [query, status, from, to, worker, refresh]);
  return <section>
    <PageTitle title="Cases" subtitle="Search by case ID, chosen name, worker, status or first-contact date."
      action={<div className="button-row"><Link className="button-link secondary-link" to="/cases/import">Import a completed PDF form</Link><Link className="button-link" to="/cases/new">Create case</Link></div>} />
    <Messages {...message} />
    <div className="filters card">
      <label>Search<input placeholder="CR-2026-011 or chosen name" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <label>Status<select value={status} onChange={(event) => setStatus(event.target.value)}><option value="">All statuses</option>{['open', 'referred', 'closed', 'paused'].map((value) => <option key={value}>{value}</option>)}</select></label>
      {workers.length > 1 && <label>Support worker<select value={worker} onChange={(event) => setWorker(event.target.value)}><option value="">All workers</option>{workers.map((item) => <option value={item.id} key={item.id}>{item.worker_id} · {item.name}</option>)}</select></label>}
      <label>First contact from<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
      <label>To<input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
    </div>
    <div className="card table-card">
      {rows.length ? <div className="table-scroll"><table><thead><tr><th>Case ID</th><th>Name to use</th><th>Worker</th><th>First contact</th><th>Status</th><th>Entry</th></tr></thead><tbody>
        {rows.map((row) => <tr key={row.id}><td><Link to={`/cases/${row.id}`}>{row.case_id}</Link></td><td>{String(row.name ?? '—')}</td><td>{String(row.worker_name ?? '—')}</td><td>{String(row.firstContactDate ?? '—')}</td><td><span className="badge">{row.status}</span></td><td>{row.source === 'paper' ? 'Paper' : 'Online'}</td></tr>)}
      </tbody></table></div> : <p className="empty">No cases found.</p>}
    </div>
    <div className="button-row">
      <a className="button-link secondary-link" href="/api/documents/blank" target="_blank" rel="noreferrer">Download blank fillable form</a>
      <button className="secondary" onClick={async () => {
        message.clear();
        try {
          const result = await api<{ caseId: string }>('/cases/paper-reserve', send('POST', {}));
          const file = await api<Blob>('/documents/blank?caseId=' + encodeURIComponent(result.caseId));
          download(file, `${result.caseId}-paper-form.pdf`);
          message.succeed(`Reserved ${result.caseId} for paper entry.`);
          setRefresh((value) => value + 1);
        } catch (reason) { message.fail(reason); }
      }}>Reserve a case ID for paper</button>
    </div>
  </section>;
}

type Field = { key: string; label: string; type?: string; options?: string[]; wide?: boolean; required?: boolean; hint?: string };
const fieldGroups: Record<string, Field[]> = {
  'Person and safe contact': [
    { key: 'name', label: 'Name to use', required: true },
    { key: 'dateOfBirthOrAgeBand', label: 'Date of birth or age band (optional)' },
    { key: 'languageAccessNeeds', label: 'Language and access needs', wide: true },
    { key: 'safeAddress', label: 'Safe address (optional)', wide: true },
    { key: 'noFixedAddress', label: 'No fixed address', type: 'checkbox' },
    { key: 'postcode', label: 'Postcode' }, { key: 'phone', label: 'Phone' }, { key: 'email', label: 'Email' },
    { key: 'firstContactDate', label: 'Date of first contact', type: 'date', required: true },
    { key: 'workerId', label: 'Support worker', type: 'worker', required: true },
    { key: 'contactArrangement', label: 'Contact arrangement', type: 'select', options: ['contact as agreed', 'person will contact us', 'not yet agreed'] },
    { key: 'safeMethods', label: 'Safe methods', type: 'checkboxes', options: ['phone', 'text', 'email', 'voicemail', 'post', 'in person'], wide: true },
    { key: 'safeTimes', label: 'Safe times' }, { key: 'safeNotes', label: 'Safe contact notes' },
    { key: 'privacyNoticeDate', label: 'Privacy notice date', type: 'date' },
    { key: 'privacyNoticeVersion', label: 'Privacy notice version' },
    { key: 'project', label: 'Project / funded service' }, { key: 'area', label: 'Borough / area' },
  ],
  'Help needed': [
    { key: 'circumstances', label: 'Circumstances', type: 'checkboxes', options: ['domestic abuse', 'refugee / asylum', 'homeless / at risk', 'disability need', 'young person', 'single parent', 'other', 'prefer not to say'], wide: true },
    { key: 'circumstancesOther', label: 'Other, in the person’s words', wide: true },
    { key: 'referralSource', label: 'How they heard about us / referred by', wide: true },
    { key: 'happeningNow', label: 'What is happening now?', type: 'textarea', wide: true },
    { key: 'goal', label: 'Person’s goal', type: 'textarea', wide: true },
    { key: 'agreedNextSteps', label: 'Agreed next steps', type: 'textarea', wide: true },
    { key: 'responsible', label: 'Who is responsible?' }, { key: 'reviewDate', label: 'Review date', type: 'date' },
  ],
  'Follow-up and sign-off': [
    { key: 'outstandingNeeds', label: 'Outstanding needs', type: 'textarea', wide: true },
    { key: 'nextContactOrClosureDate', label: 'Next contact or closure date', type: 'date' },
    { key: 'status', label: 'Status', type: 'select', options: ['open', 'referred', 'closed', 'paused'] },
    { key: 'recordedBy', label: 'Recorded by' }, { key: 'completedAt', label: 'Date completed', type: 'date' },
    { key: 'safeguardingReference', label: 'Restricted record reference (no details)' },
    { key: 'alertedWho', label: 'Who was alerted?' }, { key: 'alertedWhen', label: 'When alerted', type: 'date' },
    { key: 'source', label: 'Entry method', type: 'select', options: ['online', 'paper'] },
  ],
};

const splitList = (value?: string) => (value ?? '').split(',').map((item) => item.trim()).filter(Boolean);

function FieldInput({ field, values, set, workers, lockWorker }: {
  field: Field; values: Record<string, string>; set: (key: string, value: string) => void; workers: Worker[]; lockWorker: boolean;
}) {
  const value = values[field.key] ?? '';
  let control: ReactNode;
  if (field.type === 'checkboxes') {
    const selected = splitList(value);
    control = <div className="check-list">{field.options?.map((option) => <label key={option}><input type="checkbox" checked={selected.includes(option)} onChange={(event) => {
      set(field.key, (event.target.checked ? [...selected, option] : selected.filter((item) => item !== option)).join(', '));
    }}/>{option}</label>)}</div>;
  } else if (field.type === 'checkbox') {
    control = <input aria-label={field.label} type="checkbox" checked={value === 'true'} onChange={(event) => set(field.key, String(event.target.checked))} />;
  } else if (field.type === 'select') {
    control = <select aria-label={field.label} required={field.required} value={value} onChange={(event) => set(field.key, event.target.value)}><option value="">Select…</option>{field.options?.map((option) => <option key={option}>{option}</option>)}</select>;
  } else if (field.type === 'worker') {
    control = <select aria-label={field.label} required={field.required} value={values.workerId ?? ''} disabled={lockWorker} onChange={(event) => set('workerId', event.target.value)}><option value="">Select a support worker</option>{workers.map((worker) => <option key={worker.id} value={worker.id}>{worker.worker_id} · {worker.name}</option>)}</select>;
  } else if (field.type === 'textarea') {
    control = <textarea aria-label={field.label} required={field.required} rows={3} value={value} onChange={(event) => set(field.key, event.target.value)} />;
  } else {
    control = <input aria-label={field.label} required={field.required} type={field.type ?? 'text'} value={value} onChange={(event) => set(field.key, event.target.value)} />;
  }
  return <div className={`field-control ${field.wide ? 'wide' : ''}`}>
    <span className="field-label">{field.label}</span>{field.hint && <small className="field-hint">{field.hint}</small>}
    {control}
  </div>;
}

// A PDF picked on the import page, waiting to be attached to the case the worker is about to create.
let pendingScan: File | null = null;

function CaseEditor({ user }: { user: User }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const message = useNotice();
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [form, setForm] = useState<Record<string, string>>({ status: 'open', source: 'online' });
  const [caseRecord, setCaseRecord] = useState<CaseRecord>();
  const [tab, setTab] = useState('Person and safe contact');
  const [logs, setLogs] = useState<Row[]>([]);
  const [logForm, setLogForm] = useState<Record<string, string>>({});
  const [editingLog, setEditingLog] = useState<string | number>();
  const [outcome, setOutcome] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<Row[]>([]);
  const [certificates, setCertificates] = useState<Row[]>([]);
  const [saving, setSaving] = useState(false);
  const isNew = !id || id === 'new';
  const tabs = useMemo(() => Object.keys(fieldGroups), []);
  const location = useLocation();
  const [scanToAttach, setScanToAttach] = useState<File | null>(isNew ? pendingScan : null);

  useEffect(() => {
    const notice = (location.state as { notice?: string } | null)?.notice;
    if (notice) message.succeed(notice);
  }, [location.state]);
  useEffect(() => {
    if (isNew && pendingScan) setForm((current) => ({ ...current, source: 'paper' }));
  }, [isNew]);

  const loadDependents = async (caseId: string | number) => {
    const [logRows, outcomeRow, fileRows] = await Promise.all([
      api<Row[]>(`/cases/${caseId}/logs`), api<Record<string, unknown>>(`/cases/${caseId}/outcome`), api<Row[]>(`/cases/${caseId}/files`),
    ]);
    setLogs(logRows);
    setOutcome(Object.fromEntries(Object.entries(outcomeRow).map(([key, value]) => [key, Array.isArray(value) ? value.join(', ') : String(value ?? '')])));
    setFiles(fileRows);
    setCertificates(await api<Row[]>(`/cases/${caseId}/certificates`));
  };

  useEffect(() => {
    api<Worker[]>('/workers').then((items) => {
      setWorkers(items);
      if (!isNew && id) {
        return api<CaseRecord>(`/cases/${id}`).then(async (record) => {
          setCaseRecord(record);
          const values: Record<string, string> = {};
          for (const [key, value] of Object.entries(record)) {
            values[key] = Array.isArray(value) ? value.join(', ') : typeof value === 'boolean' ? String(value) : String(value ?? '');
          }
          if (record.status === 'paper_reserved') values.status = 'open';
          setForm((current) => ({ ...current, ...values, workerId: String(record.worker_id ?? '') }));
          await loadDependents(record.id);
        });
      }
      if (user.role === 'support_worker') setForm((current) => ({ ...current, workerId: String(user.id) }));
      return undefined;
    }).catch(message.fail);
  }, [id, isNew, user.id, user.role]);

  const setField = (key: string, value: string) => setForm((current) => ({ ...current, [key]: value }));
  const saveCase = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    message.clear();
    const payload: Record<string, unknown> = {
      ...form,
      workerId: form.workerId ? Number(form.workerId) : undefined,
      circumstances: (form.circumstances ?? '').split(',').map((item) => item.trim()).filter(Boolean),
      safeMethods: (form.safeMethods ?? '').split(',').map((item) => item.trim()).filter(Boolean),
      noFixedAddress: form.noFixedAddress === 'true',
    };
    try {
      const saved = await api<CaseRecord>(isNew ? '/cases' : `/cases/${id}`, send(isNew ? 'POST' : 'PUT', payload));
      setCaseRecord(saved);
      setForm((current) => ({ ...current, id: String(saved.id), case_id: saved.case_id, source: saved.source }));
      let notice = `${saved.case_id} saved.`;
      if (isNew && scanToAttach) {
        const body = new FormData();
        body.append('file', scanToAttach);
        try {
          await api(`/cases/${saved.id}/files`, { method: 'POST', body });
          notice += ' The scanned form is attached (see Support log › Attached documents).';
        } catch (reason) {
          notice += ` The scanned form could not be attached: ${reason instanceof Error ? reason.message : String(reason)}`;
        }
        pendingScan = null;
        setScanToAttach(null);
      }
      message.succeed(notice);
      if (isNew) navigate(`/cases/${saved.id}`, { replace: true, state: { notice } });
      else await loadDependents(saved.id);
    } catch (reason) { message.fail(reason); } finally { setSaving(false); }
  };

  const saveLog = async (event: FormEvent) => {
    event.preventDefault();
    if (!caseRecord) return message.fail(new Error('Save the case before adding a support log.'));
    try {
      const path = `/cases/${caseRecord.id}/logs${editingLog ? `/${editingLog}` : ''}`;
      await api(path, send(editingLog ? 'PUT' : 'POST', logForm));
      setLogForm({});
      setEditingLog(undefined);
      await loadDependents(caseRecord.id);
      message.succeed('Support log saved.');
    } catch (reason) { message.fail(reason); }
  };

  const saveOutcome = async (event: FormEvent) => {
    event.preventDefault();
    if (!caseRecord) return;
    try {
      const payload = { ...outcome, evidence: (outcome.evidence ?? '').split(',').map((item) => item.trim()).filter(Boolean) };
      await api(`/cases/${caseRecord.id}/outcome`, send('PUT', payload));
      message.succeed('Outcome and follow-up saved.');
    } catch (reason) { message.fail(reason); }
  };

  const attachScan = async (file?: File) => {
    if (!file || !caseRecord) return;
    const body = new FormData();
    body.append('file', file);
    try {
      await api(`/cases/${caseRecord.id}/files`, { method: 'POST', body });
      await loadDependents(caseRecord.id);
      message.succeed('Paper scan attached securely.');
    } catch (reason) { message.fail(reason); }
  };

  const downloadCasePdf = async () => {
    if (!caseRecord) return;
    try { download(await api<Blob>(`/cases/${caseRecord.id}/pdf`), `${caseRecord.case_id}.pdf`); }
    catch (reason) { message.fail(reason); }
  };

  return <section>
    <PageTitle title={caseRecord?.case_id ?? 'New case'} subtitle={caseRecord ? `Status: ${caseRecord.status} · Entered ${caseRecord.source === 'paper' ? 'from paper' : 'online'}` : 'A case ID is assigned when you first save.'}
      action={caseRecord && user.role === 'admin' ? <Link className="button-link secondary-link" to={`/certificates?case=${caseRecord.id}`}>Issue certificate</Link> : undefined} />
    <p className="helper">Don’t record detailed abuse histories, diagnoses or immigration documents here. People share only what they feel safe sharing.</p>
    <Messages {...message} />
    {isNew && scanToAttach && <div className="helper" role="status">
      The scanned form <strong>{scanToAttach.name}</strong> will be attached to this case when you save it. Type in the details from the PDF below.
      {' '}<button type="button" className="text-button" onClick={() => { pendingScan = null; setScanToAttach(null); }}>Don’t attach it</button>
    </div>}
    <div className="button-row">
      {isNew && <Link className="button-link secondary-link" to="/cases/import">Import a completed PDF form</Link>}
      {caseRecord && <button className="secondary" onClick={() => void downloadCasePdf()}>Download filled PDF</button>}
      {caseRecord && <label className="button-link secondary-link file-picker">Attach scanned paper form<input type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" onChange={(event) => void attachScan(event.target.files?.[0])} /></label>}
    </div>
    <div className="tabs" role="tablist">{[...tabs, 'Support log', 'Outcome review', ...(user.role === 'safeguarding_lead' ? ['Restricted record'] : [])].map((name) =>
      <button key={name} role="tab" aria-selected={tab === name} className={tab === name ? 'active' : ''} onClick={() => setTab(name)}>{name}</button>)}</div>
    {fieldGroups[tab] && <form className="card form-grid" onSubmit={saveCase}>
      {fieldGroups[tab].map((field) => <FieldInput key={field.key} field={field} values={form} set={setField} workers={workers} lockWorker={user.role === 'support_worker'} />)}
      <div className="wide form-actions"><button disabled={saving}>{saving ? 'Saving…' : 'Save this section'}</button>{caseRecord && <span className="muted">Case ID: {caseRecord.case_id}</span>}</div>
    </form>}
    {tab === 'Support log' && <div className="card">
      {!caseRecord ? <p>Save the person and first-contact details first.</p> : <>
        <h2>Support log</h2>
        <form className="form-grid compact" onSubmit={saveLog}>
          <label>Date<input type="date" required value={logForm.contactDate ?? ''} onChange={(event) => setLogForm({ ...logForm, contactDate: event.target.value })} /></label>
          <label>Type of help<select required value={logForm.type ?? ''} onChange={(event) => setLogForm({ ...logForm, type: event.target.value })}><option value="">Choose…</option>{['food', 'clothing', 'travel', 'class', 'referral', 'advice', 'other'].map((v) => <option key={v}>{v}</option>)}</select></label>
          <label>Result / referral stage<select value={logForm.result ?? ''} onChange={(event) => setLogForm({ ...logForm, result: event.target.value })}><option value="">Choose…</option>{['details given', 'referral made', 'access confirmed', 'received', 'attended', 'other'].map((v) => <option key={v}>{v}</option>)}</select></label>
          <label className="wide">What we did or provided<textarea rows={3} value={logForm.description ?? ''} onChange={(event) => setLogForm({ ...logForm, description: event.target.value })} /></label>
          <label className="wide">Notes (staff, minutes, £ value, evidence ref…)<textarea rows={2} value={logForm.notes ?? ''} onChange={(event) => setLogForm({ ...logForm, notes: event.target.value })} /></label>
          <div className="wide form-actions"><button>{editingLog ? 'Update entry' : 'Add support log entry'}</button>{editingLog && <button type="button" className="secondary" onClick={() => { setEditingLog(undefined); setLogForm({}); }}>Cancel edit</button>}</div>
        </form>
        <div className="table-scroll"><table><thead><tr><th>Date</th><th>Type</th><th>What happened</th><th>Result</th><th>Notes</th><th>Actions</th></tr></thead><tbody>
          {logs.map((log) => <tr key={String(log.id)}><td>{String(log.contactDate ?? '')}</td><td>{String(log.type ?? '')}</td><td>{String(log.description ?? '')}</td><td>{String(log.result ?? '')}</td><td className="pre-wrap">{String(log.notes ?? '')}</td><td><button className="text-button" onClick={() => { setEditingLog(log.id); setLogForm({ contactDate: String(log.contactDate ?? ''), type: String(log.type ?? ''), description: String(log.description ?? ''), result: String(log.result ?? ''), notes: String(log.notes ?? '') }); }}>Edit</button> <button className="text-button danger-text" onClick={async () => { if (!window.confirm('Delete this support log entry?')) return; try { await api(`/cases/${caseRecord.id}/logs/${log.id}`, { method: 'DELETE' }); await loadDependents(caseRecord.id); } catch (reason) { message.fail(reason); } }}>Delete</button></td></tr>)}
        </tbody></table></div>
        {certificates.length > 0 && <p>Certificates linked to this case: {certificates.map((item) => String(item.certificateId)).join(', ')}</p>}
        {files.length > 0 && <div><h3>Attached documents</h3><ul>{files.map((file) => <li key={String(file.id)}><button className="text-button" onClick={async () => {
          try { const blob = await api<Blob>(`/cases/${caseRecord.id}/files/${file.id}`); download(blob, String(file.original_name)); }
          catch (reason) { message.fail(reason); }
        }}>{String(file.original_name)}</button></li>)}</ul></div>}
      </>}
    </div>}
    {tab === 'Outcome review' && <div className="card">
      {!caseRecord ? <p>Save the case before recording an outcome.</p> : <form className="form-grid" onSubmit={saveOutcome}>
        <label>Review date<input type="date" value={outcome.reviewDate ?? ''} onChange={(event) => setOutcome({ ...outcome, reviewDate: event.target.value })} /></label>
        <label>Completed by<input value={outcome.completedBy ?? ''} onChange={(event) => setOutcome({ ...outcome, completedBy: event.target.value })} /></label>
        <label>Outcome<select value={outcome.result ?? ''} onChange={(event) => setOutcome({ ...outcome, result: event.target.value })}><option value="">Choose…</option>{['met', 'partly met', 'not met', 'too early', 'unknown', 'mixed'].map((v) => <option key={v}>{v}</option>)}</select></label>
        <label>Evidence (comma separated)<input value={outcome.evidence ?? ''} placeholder="Person’s account, staff observation…" onChange={(event) => setOutcome({ ...outcome, evidence: event.target.value })} /></label>
        <label className="wide">What changed?<textarea rows={3} value={outcome.whatChanged ?? ''} onChange={(event) => setOutcome({ ...outcome, whatChanged: event.target.value })} /></label>
        <label className="wide">Person’s feedback (optional)<textarea rows={2} value={outcome.feedback ?? ''} onChange={(event) => setOutcome({ ...outcome, feedback: event.target.value })} /></label>
        <label>Evidence reference<input value={outcome.evidenceReference ?? ''} onChange={(event) => setOutcome({ ...outcome, evidenceReference: event.target.value })} /></label>
        <label>Evidence location<input value={outcome.evidenceLocation ?? ''} onChange={(event) => setOutcome({ ...outcome, evidenceLocation: event.target.value })} /></label>
        <label className="wide">Outstanding needs<textarea rows={2} value={outcome.outstandingNeeds ?? ''} onChange={(event) => setOutcome({ ...outcome, outstandingNeeds: event.target.value })} /></label>
        <label>Next contact<input type="date" value={outcome.nextContactDate ?? ''} onChange={(event) => setOutcome({ ...outcome, nextContactDate: event.target.value })} /></label>
        <label>Case status<select value={outcome.status ?? form.status ?? 'open'} onChange={(event) => setOutcome({ ...outcome, status: event.target.value })}>{['open', 'referred', 'closed', 'paused'].map((v) => <option key={v}>{v}</option>)}</select></label>
        <label>Date completed<input type="date" value={outcome.completedAt ?? ''} onChange={(event) => setOutcome({ ...outcome, completedAt: event.target.value })} /></label>
        <div className="wide"><button>Save outcome and follow-up</button></div>
      </form>}
    </div>}
    {tab === 'Restricted record' && user.role === 'safeguarding_lead' && caseRecord && <SafeguardingRecord caseId={String(caseRecord.id)} />}
  </section>;
}

type ImportLog = { row: number; contactDate: string; type: string; description: string; result: string; notes: string; include: boolean };
type ImportPreview = {
  status: 'ok' | 'no_fields' | 'unrecognised' | 'unreadable';
  message?: string;
  requestId?: string;
  fieldCount: number;
  fieldNames: string[];
  version?: { id: string; label: string; layout: string | null };
  matchedCount?: number;
  case?: Record<string, unknown>;
  outcome?: Record<string, unknown>;
  supportLogs?: Omit<ImportLog, 'include'>[];
  caseId?: { fromPdf: string; use: string; state: 'new' | 'unused' | 'reserved'; note?: string; warning?: string };
  warnings?: string[];
  skippedFields?: { name: string; reason: string }[];
};

const LOG_TYPES = ['food', 'clothing', 'travel', 'class', 'referral', 'advice', 'other'];
const LOG_RESULTS = ['details given', 'referral made', 'access confirmed', 'received', 'attended', 'other'];
const outcomeFields: Field[] = [
  { key: 'reviewDate', label: 'Review date', type: 'date' },
  { key: 'completedBy', label: 'Completed by' },
  { key: 'result', label: 'Outcome', type: 'select', options: ['met', 'partly met', 'not met', 'too early', 'unknown', 'mixed'] },
  { key: 'evidence', label: 'How we know (comma separated)', wide: true },
  { key: 'whatChanged', label: 'What changed?', type: 'textarea', wide: true },
  { key: 'feedback', label: 'Person’s feedback', type: 'textarea', wide: true },
  { key: 'evidenceReference', label: 'Evidence reference' },
  { key: 'evidenceLocation', label: 'Evidence location' },
  { key: 'outstandingNeeds', label: 'Outstanding needs', type: 'textarea', wide: true },
  { key: 'nextContactDate', label: 'Next contact', type: 'date' },
  { key: 'status', label: 'Case status', type: 'select', options: ['open', 'referred', 'closed', 'paused'] },
  { key: 'completedAt', label: 'Date completed', type: 'date' },
];

const asFormValues = (record: Record<string, unknown> = {}) => Object.fromEntries(Object.entries(record).map(([key, value]) =>
  [key, Array.isArray(value) ? value.join(', ') : String(value ?? '')]));

function ImportPdf({ user }: { user: User }) {
  const navigate = useNavigate();
  const message = useNotice();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ImportPreview>();
  const [caseForm, setCaseForm] = useState<Record<string, string>>({});
  const [outcome, setOutcome] = useState<Record<string, string>>({});
  const [logs, setLogs] = useState<ImportLog[]>([]);
  const [showEmpty, setShowEmpty] = useState(false);
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [cases, setCases] = useState<CaseRecord[]>([]);
  const [attachTo, setAttachTo] = useState('');
  useEffect(() => { api<Worker[]>('/workers').then(setWorkers).catch(message.fail); }, []);

  const reset = () => { setPreview(undefined); setFile(null); message.clear(); };

  const upload = async (picked?: File) => {
    if (!picked) return;
    setFile(picked);
    setBusy(true);
    message.clear();
    try {
      const body = new FormData();
      body.append('file', picked);
      const result = await api<ImportPreview>('/documents/import', { method: 'POST', body });
      setPreview(result);
      if (result.status === 'ok') {
        setCaseForm({ status: 'open', ...asFormValues(result.case), source: 'paper' });
        setOutcome(asFormValues(result.outcome));
        setLogs((result.supportLogs ?? []).map((log) => ({ ...log, include: true })));
      } else {
        api<CaseRecord[]>('/cases').then(setCases).catch(() => setCases([]));
      }
    } catch (reason) { message.fail(reason); } finally { setBusy(false); }
  };

  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    if (!preview) return;
    setBusy(true);
    message.clear();
    const caseData: Record<string, unknown> = {
      ...caseForm,
      workerId: caseForm.workerId ? Number(caseForm.workerId) : undefined,
      safeMethods: splitList(caseForm.safeMethods),
      circumstances: splitList(caseForm.circumstances),
      noFixedAddress: caseForm.noFixedAddress === 'true',
    };
    try {
      const saved = await api<{ case: CaseRecord; warnings: string[] }>('/documents/import/confirm', send('POST', {
        caseId: preview.caseId?.use ?? '',
        case: caseData,
        supportLogs: logs.filter((log) => log.include).map(({ row: _row, include: _include, ...log }) => log),
        outcome: { ...outcome, evidence: splitList(outcome.evidence) },
      }));
      const notice = [`${saved.case.case_id} saved from the PDF form.`, ...saved.warnings].join(' ');
      navigate(`/cases/${saved.case.id}`, { state: { notice } });
    } catch (reason) { message.fail(reason); } finally { setBusy(false); }
  };

  const attachToExisting = async () => {
    if (!file || !attachTo) return;
    setBusy(true);
    try {
      const body = new FormData();
      body.append('file', file);
      await api(`/cases/${attachTo}/files`, { method: 'POST', body });
      navigate(`/cases/${attachTo}`, { state: { notice: 'The PDF is attached as a scanned form. Type the details in from it.' } });
    } catch (reason) { message.fail(reason); } finally { setBusy(false); }
  };

  const setLog = (index: number, patch: Partial<ImportLog>) => setLogs((current) => current.map((log, i) => (i === index ? { ...log, ...patch } : log)));
  const shown = (field: Field, values: Record<string, string>) => showEmpty || field.required || field.type === 'worker'
    || (values[field.key] ?? '') !== '' && values[field.key] !== 'false';

  return <section>
    <PageTitle title="Import a completed PDF form" subtitle="Works with the CRMS form, the original 4-page form and the 2-page short form. Nothing is saved until you confirm." />
    <Messages {...message} />

    {!preview && <div className="card">
      <p>Choose a filled-in Community Rise PDF. You’ll see every value it contains before anything is saved.</p>
      <label className="button-link file-picker">{busy ? 'Reading the PDF…' : 'Choose PDF'}<input type="file" accept="application/pdf" disabled={busy} onChange={(event) => void upload(event.target.files?.[0])} /></label>
    </div>}

    {preview && preview.status !== 'ok' && <div className="card">
      <p className="error" role="alert">{preview.message}</p>
      {preview.status === 'unrecognised' && <details><summary>Field names found in this PDF ({preview.fieldCount})</summary><ul>{preview.fieldNames.map((name) => <li key={name}><code>{name}</code></li>)}</ul></details>}
      <div className="button-row">
        <button onClick={() => { pendingScan = file; navigate('/cases/new'); }}>Attach as a scanned form to a new case</button>
        <button className="secondary" onClick={reset}>Choose a different PDF</button>
      </div>
      {cases.length > 0 && <div className="form-grid compact">
        <label>Or attach it to an existing case<select value={attachTo} onChange={(event) => setAttachTo(event.target.value)}><option value="">Choose a case…</option>{cases.map((item) => <option key={item.id} value={item.id}>{item.case_id} · {String(item.name ?? '')}</option>)}</select></label>
        <div className="form-actions"><button className="secondary" disabled={!attachTo || busy} onClick={() => void attachToExisting()}>Attach to this case</button></div>
      </div>}
      {preview.requestId && <p className="muted">Request ID: {preview.requestId}</p>}
    </div>}

    {preview?.status === 'ok' && <form onSubmit={confirm}>
      <div className="card">
        <h2>Check the imported details</h2>
        <p><strong>Form found:</strong> {preview.version?.label}{preview.version?.layout ? ` (${preview.version.layout})` : ''}. {preview.matchedCount} of {preview.fieldCount} fields in the PDF were recognised.</p>
        <p><strong>Case ID:</strong> {preview.caseId?.use || 'a new case ID will be created when you save'}{preview.caseId?.note ? `. ${preview.caseId.note}` : ''}</p>
        {(preview.warnings?.length ?? 0) > 0 && <div className="helper" role="alert"><strong>Please check:</strong><ul>{preview.warnings?.map((warning) => <li key={warning}>{warning}</li>)}</ul></div>}
        {(preview.skippedFields?.length ?? 0) > 0 && <details><summary>{preview.skippedFields?.length} field{preview.skippedFields?.length === 1 ? ' was' : 's were'} skipped because the form version doesn’t have them</summary>
          <ul>{preview.skippedFields?.map((field) => <li key={field.name}><code>{field.name}</code></li>)}</ul></details>}
        <label className="inline-check"><input type="checkbox" checked={showEmpty} onChange={(event) => setShowEmpty(event.target.checked)} /> Show empty fields too</label>
        <p className="muted">Nothing has been saved yet. Check each value against the paper form and correct anything that’s wrong.</p>
      </div>

      {Object.entries(fieldGroups).map(([group, fields]) => {
        const visible = fields.filter((field) => field.key !== 'source' && shown(field, caseForm));
        return visible.length > 0 && <div className="card form-grid" key={group}>
          <h2 className="wide">{group}</h2>
          {visible.map((field) => <FieldInput key={field.key} field={field} values={caseForm} set={(key, value) => setCaseForm((current) => ({ ...current, [key]: value }))} workers={workers} lockWorker={user.role === 'support_worker'} />)}
        </div>;
      })}

      {(() => {
        const known = new Set(Object.values(fieldGroups).flat().map((field) => field.key).concat(['source', 'workerId', 'status']));
        const extra = Object.keys(caseForm).filter((key) => !known.has(key) && caseForm[key] !== '');
        const labels: Record<string, string> = { workerName: 'Support worker as written on the form' };
        return extra.length > 0 && <div className="card form-grid">
          <h2 className="wide">Other values from the form</h2>
          {extra.map((key) => <FieldInput key={key} field={{ key, label: labels[key] ?? key }} values={caseForm} set={(name, value) => setCaseForm((current) => ({ ...current, [name]: value }))} workers={workers} lockWorker />)}
        </div>;
      })()}

      <div className="card">
        <h2>Support log ({logs.filter((log) => log.include).length} of {logs.length} rows will be saved)</h2>
        {logs.length === 0 && <p className="muted">The form’s support log was empty.</p>}
        {logs.map((log, index) => <fieldset key={log.row} className="form-grid compact log-review">
          <legend><label className="inline-check"><input type="checkbox" checked={log.include} onChange={(event) => setLog(index, { include: event.target.checked })} /> Save row {log.row} from the form</label></legend>
          {log.include && <>
            <label>Date<input type="date" required value={log.contactDate} onChange={(event) => setLog(index, { contactDate: event.target.value })} /></label>
            <label>Type of help<select required value={log.type} onChange={(event) => setLog(index, { type: event.target.value })}>{LOG_TYPES.map((value) => <option key={value}>{value}</option>)}</select></label>
            <label>Result / referral stage<select value={log.result} onChange={(event) => setLog(index, { result: event.target.value })}><option value="">Choose…</option>{LOG_RESULTS.map((value) => <option key={value}>{value}</option>)}</select></label>
            <label className="wide">What we did or provided<textarea rows={2} value={log.description} onChange={(event) => setLog(index, { description: event.target.value })} /></label>
            <label className="wide">Notes (form columns the CRMS has no field for)<textarea rows={3} value={log.notes} onChange={(event) => setLog(index, { notes: event.target.value })} /></label>
          </>}
        </fieldset>)}
      </div>

      {(showEmpty || outcomeFields.some((field) => shown(field, outcome))) && <div className="card form-grid">
        <h2 className="wide">Outcome review</h2>
        {outcomeFields.filter((field) => shown(field, outcome)).map((field) => <FieldInput key={field.key} field={field} values={outcome} set={(key, value) => setOutcome((current) => ({ ...current, [key]: value }))} workers={workers} lockWorker />)}
      </div>}

      <div className="button-row">
        <button disabled={busy}>{busy ? 'Saving…' : 'Confirm and save case'}</button>
        <button type="button" className="secondary" onClick={reset}>Cancel and choose another PDF</button>
      </div>
    </form>}
  </section>;
}

function UsersPage() {
  const message = useNotice();
  const [users, setUsers] = useState<Row[]>([]);
  const [certificates, setCertificates] = useState<Row[]>([]);
  const [form, setForm] = useState({ name: '', email: '', role: 'support_worker', password: '' });
  const reload = () => api<Row[]>('/users').then(setUsers).catch(message.fail);
  useEffect(() => { void reload(); api<Row[]>('/certificates').then(setCertificates).catch(message.fail); }, []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try { await api('/users', send('POST', form)); setForm({ name: '', email: '', role: 'support_worker', password: '' }); message.succeed('User created.'); await reload(); }
    catch (reason) { message.fail(reason); }
  };
  return <section><PageTitle title="Support workers and team" subtitle="Add staff or volunteers, deactivate accounts, and reset passwords."/><Messages {...message}/>
    <form className="card form-grid compact" onSubmit={submit}><h2 className="wide">Add a user</h2>
      <label>Name<input required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })}/></label>
      <label>Email<input type="email" required value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })}/></label>
      <label>Role<select value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })}><option value="support_worker">Support worker</option><option value="safeguarding_lead">Safeguarding lead</option></select></label>
      <label>Temporary password (12+ characters)<input type="password" minLength={12} required value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })}/></label>
      <div className="wide"><button>Add user</button></div>
    </form>
    <div className="card table-card"><div className="table-scroll"><table><thead><tr><th>Worker ID</th><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Worker certificates</th><th>Manage</th></tr></thead><tbody>
      {users.map((item) => <tr key={String(item.id)}><td>{String(item.worker_id ?? '—')}</td><td>{String(item.name)}</td><td>{String(item.email)}</td><td>{String(item.role)}</td><td>{item.active ? 'Active' : 'Deactivated'}</td><td>{certificates.filter((certificate) => String(certificate.workerUserId ?? '') === String(item.id)).map((certificate) => String(certificate.certificateId)).join(', ') || '—'}</td><td>
        <button className="text-button" onClick={async () => { const password = window.prompt('Enter a new temporary password (at least 12 characters):'); if (!password) return; try { await api(`/users/${item.id}`, send('PATCH', { password })); message.succeed('Password reset.'); } catch (reason) { message.fail(reason); } }}>Reset password</button>
        <button className="text-button" onClick={async () => { try { await api(`/users/${item.id}`, send('PATCH', { active: !item.active })); await reload(); } catch (reason) { message.fail(reason); } }}>{item.active ? 'Deactivate' : 'Reactivate'}</button>
      </td></tr>)}
    </tbody></table></div></div>
  </section>;
}

function Certificates() {
  const message = useNotice();
  const [rows, setRows] = useState<Row[]>([]);
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [search, setSearch] = useState(new URLSearchParams(window.location.search).get('case') ?? '');
  const [form, setForm] = useState<Record<string, string>>({ recipientType: 'client', date: new Date().toISOString().slice(0, 10), issuedBy: '' });
  const reload = () => api<Row[]>('/certificates').then(setRows).catch(message.fail);
  useEffect(() => { void reload(); api<Worker[]>('/workers').then(setWorkers).catch(message.fail); }, []);
  const set = (key: string, value: string) => setForm((current) => ({ ...current, [key]: value }));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const payload = { ...form, caseId: form.recipientType === 'client' && form.caseId ? Number(form.caseId) : undefined, workerUserId: form.recipientType === 'worker' && form.workerUserId ? Number(form.workerUserId) : undefined, hours: form.hours ? Number(form.hours) : undefined };
    try { const certificate = await api<{ certificate_id: string }>('/certificates', send('POST', payload)); message.succeed(`Issued ${certificate.certificate_id}.`); await reload(); }
    catch (reason) { message.fail(reason); }
  };
  return <section><PageTitle title="Certificates" subtitle="Issue participation certificates and manage revocations."/><Messages {...message}/>
    <form className="card form-grid" onSubmit={submit}><h2 className="wide">Issue a certificate</h2>
      <label>Recipient type<select value={form.recipientType} onChange={(event) => set('recipientType', event.target.value)}><option value="client">Client</option><option value="worker">Support worker</option></select></label>
      {form.recipientType === 'client' ? <label>Case record ID<input required type="number" min="1" value={form.caseId ?? search} onChange={(event) => { set('caseId', event.target.value); setSearch(event.target.value); }}/></label> :
        <label>Support worker<select required value={form.workerUserId ?? ''} onChange={(event) => set('workerUserId', event.target.value)}><option value="">Choose…</option>{workers.map((worker) => <option key={worker.id} value={worker.id}>{worker.worker_id} · {worker.name}</option>)}</select></label>}
      <label>Person’s name<input required value={form.name ?? ''} onChange={(event) => set('name', event.target.value)}/></label>
      <label>Course or activity<input required value={form.course ?? ''} onChange={(event) => set('course', event.target.value)}/></label>
      <label>Start date<input type="date" value={form.startDate ?? ''} onChange={(event) => set('startDate', event.target.value)}/></label>
      <label>End date<input type="date" value={form.endDate ?? ''} onChange={(event) => set('endDate', event.target.value)}/></label>
      <label>Issue date<input required type="date" value={form.date ?? ''} onChange={(event) => set('date', event.target.value)}/></label>
      <label>Hours<input type="number" min="0" step="0.5" value={form.hours ?? ''} onChange={(event) => set('hours', event.target.value)}/></label>
      <label>Issued by<input required value={form.issuedBy ?? ''} onChange={(event) => set('issuedBy', event.target.value)}/></label>
      <p className="wide muted">Certificate wording records attendance or participation and is not an accredited qualification.</p>
      <div className="wide"><button>Issue certificate</button></div>
    </form>
    <div className="card table-card"><h2>Issued certificates</h2><div className="table-scroll"><table><thead><tr><th>Certificate</th><th>Name</th><th>Course</th><th>Date</th><th>Status</th><th>Actions</th></tr></thead><tbody>
      {rows.map((row) => <tr key={String(row.certificateId)}><td>{String(row.certificateId)}</td><td>{String(row.name)}</td><td>{String(row.course)}</td><td>{String(row.date)}</td><td>{row.revoked ? 'Revoked' : 'Valid'}</td><td>
        <button className="text-button" onClick={async () => { try { const blob = await api<Blob>(`/certificates/${row.certificateId}/pdf`); download(blob, `${row.certificateId}.pdf`); } catch (reason) { message.fail(reason); } }}>Download PDF</button>
        <Link className="text-button" to={`/verify/${row.certificateId}`} target="_blank">Verify</Link>
        {!row.revoked && <button className="text-button danger-text" onClick={async () => { if (!window.confirm(`Revoke ${String(row.certificateId)}?`)) return; try { await api(`/certificates/${row.certificateId}/revoke`, send('POST')); await reload(); } catch (reason) { message.fail(reason); } }}>Revoke</button>}
      </td></tr>)}
    </tbody></table></div></div>
  </section>;
}

function VerifyCertificate() {
  const { certificateId = '' } = useParams();
  const message = useNotice();
  const [certificate, setCertificate] = useState<{ valid: boolean; name: string; course: string; date: string }>();
  useEffect(() => { api<typeof certificate>(`/public/verify/${encodeURIComponent(certificateId)}`).then(setCertificate).catch(message.fail); }, [certificateId]);
  return <main className="login-page"><article className="card verify-card">
    <div className="brand-mark">CR</div><p className="eyebrow">COMMUNITY RISE · CHARITY 1220618</p><h1>Certificate verification</h1><Messages {...message}/>
    {certificate && <><p className={certificate.valid ? 'badge good' : 'badge revoked'}>{certificate.valid ? 'Valid' : 'Revoked'}</p><dl><dt>Name</dt><dd>{certificate.name}</dd><dt>Course or activity</dt><dd>{certificate.course}</dd><dt>Date</dt><dd>{certificate.date}</dd></dl><p className="muted">This certificate records attendance or participation, not an accredited qualification.</p></>}
  </article></main>;
}

function Reports() {
  const message = useNotice();
  const [filters, setFilters] = useState({ from: '', to: '', project: '', area: '', worker: '' });
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [report, setReport] = useState<Record<string, unknown>>();
  useEffect(() => { api<Worker[]>('/workers').then(setWorkers).catch(message.fail); }, []);
  const query = () => new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
  const load = async (event: FormEvent) => { event.preventDefault(); try { setReport(await api(`/reports?${query()}`)); } catch (reason) { message.fail(reason); } };
  return <section><PageTitle title="Reports" subtitle="Aggregate funder reporting only. Names and contact details are never exported."/><Messages {...message}/>
    <form className="card form-grid compact" onSubmit={load}>
      <label>From<input type="date" value={filters.from} onChange={(event) => setFilters({ ...filters, from: event.target.value })}/></label>
      <label>To<input type="date" value={filters.to} onChange={(event) => setFilters({ ...filters, to: event.target.value })}/></label>
      <label>Project<input value={filters.project} onChange={(event) => setFilters({ ...filters, project: event.target.value })}/></label>
      <label>Area<input value={filters.area} onChange={(event) => setFilters({ ...filters, area: event.target.value })}/></label>
      <label>Support worker<select value={filters.worker} onChange={(event) => setFilters({ ...filters, worker: event.target.value })}><option value="">All workers</option>{workers.map((item) => <option value={item.id} key={item.id}>{item.worker_id} · {item.name}</option>)}</select></label>
      <div className="wide button-row"><button>Run report</button><button type="button" className="secondary" onClick={async () => { try { download(await api<Blob>(`/reports?${query()}&format=csv`), 'community-rise-report.csv'); } catch (reason) { message.fail(reason); } }}>Export CSV</button></div>
    </form>
    {report && <div className="card"><h2>Summary counts</h2><ReportValue value={report}/></div>}
  </section>;
}

function ReportValue({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (!value || typeof value !== 'object') return <span>{String(value ?? '—')}</span>;
  return <ul className={depth ? 'report-nested' : 'report-list'}>{Object.entries(value).map(([key, item]) =>
    <li key={key}><strong>{key.replaceAll(/([A-Z])/g, ' $1').replaceAll('_', ' ')}:</strong> <ReportValue value={item} depth={depth + 1}/></li>)}</ul>;
}

function Settings() {
  const message = useNotice();
  const [years, setYears] = useState('6');
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [next, setNext] = useState('1');
  const [review, setReview] = useState<Row[]>([]);
  useEffect(() => {
    api<Record<string, unknown>>('/settings').then((settings) => setYears(String(settings.retention_years ?? 6))).catch(message.fail);
    api<Row[]>('/retention/due').then(setReview).catch(message.fail);
  }, []);
  return <section><PageTitle title="Settings and retention" subtitle="Manage case ID numbering and closed-case review."/><Messages {...message}/>
    <form className="card form-grid compact" onSubmit={async (event) => { event.preventDefault(); try { await api('/settings/retention', send('PUT', { years: Number(years) })); message.succeed('Retention period saved.'); } catch (reason) { message.fail(reason); } }}>
      <h2 className="wide">Closed-case retention</h2><p className="wide muted">Review closed cases after the configured number of years. Deleting content is permanent and logged.</p>
      <label>Review after (years)<input type="number" min="1" max="30" value={years} onChange={(event) => setYears(event.target.value)}/></label><div className="form-actions"><button>Save retention setting</button></div>
    </form>
    <form className="card form-grid compact" onSubmit={async (event) => { event.preventDefault(); try { await api('/settings/case-next', send('POST', { year: Number(year), next: Number(next) })); message.succeed(`Next case ID will start at ${next}. This setting can only be used once.`); } catch (reason) { message.fail(reason); } }}>
      <h2 className="wide">Initial case number</h2><p className="wide muted">One-time setup only. Use when paper records already have earlier numbers for a year.</p>
      <label>Year<input type="number" min="2000" max="9999" value={year} onChange={(event) => setYear(event.target.value)}/></label><label>Next starting number<input type="number" min="1" value={next} onChange={(event) => setNext(event.target.value)}/></label><div className="form-actions"><button>Set next number</button></div>
    </form>
    <div className="card"><h2>Cases due for review</h2>{review.length ? <ul>{review.map((item) => <li key={String(item.id)}>{String(item.case_id)} · closed {String(item.completed_at ?? 'date not recorded')} <button className="text-button danger-text" onClick={async () => {
      if (!window.confirm(`Permanently delete the case content for ${String(item.case_id)}?`)) return;
      try { await api(`/retention/${item.id}`, { method: 'DELETE' }); setReview((current) => current.filter((entry) => entry.id !== item.id)); message.succeed('Case content deleted and recorded in the audit log.'); } catch (reason) { message.fail(reason); }
    }}>Delete content</button></li>)}</ul> : <p>No closed cases are currently due for review.</p>}</div>
  </section>;
}

function Audit() {
  const message = useNotice();
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => { api<Row[]>('/audit').then(setRows).catch(message.fail); }, []);
  return <section><PageTitle title="Audit log" subtitle="Access and change events, including case views, downloads and deletions."/><Messages {...message}/>
    <div className="card table-card"><div className="table-scroll"><table><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Case</th></tr></thead><tbody>
      {rows.map((row) => <tr key={String(row.id)}><td>{new Date(String(row.occurred_at)).toLocaleString()}</td><td>{String(row.actor_name ?? 'Deleted user')}</td><td>{String(row.action)}</td><td>{String(row.public_case_id ?? '—')}</td></tr>)}
    </tbody></table></div></div></section>;
}

function SafeguardingRecord({ caseId }: { caseId: string }) {
  const message = useNotice();
  const [form, setForm] = useState<Record<string, string>>({});
  useEffect(() => { api<Record<string, unknown>>(`/cases/${caseId}/safeguarding`).then((row) => setForm(Object.fromEntries(Object.entries(row).map(([key, value]) => [key, String(value ?? '')])))).catch(message.fail); }, [caseId]);
  return <div className="card">
    <h2>Restricted safeguarding record · {caseId}</h2><p className="helper">This content is restricted to safeguarding leads and is stored separately from the case record.</p><Messages {...message}/>
    <form className="form-grid" onSubmit={async (event) => { event.preventDefault(); try { await api(`/cases/${caseId}/safeguarding`, send('PUT', form)); message.succeed('Restricted record saved.'); } catch (reason) { message.fail(reason); } }}>
      <label className="wide">Restricted safeguarding details<textarea rows={8} value={form.details ?? ''} onChange={(event) => setForm({ ...form, details: event.target.value })}/></label>
      <label>Record reference<input value={form.reference ?? ''} onChange={(event) => setForm({ ...form, reference: event.target.value })}/></label>
      <label>Who was alerted?<input value={form.alertedWho ?? ''} onChange={(event) => setForm({ ...form, alertedWho: event.target.value })}/></label>
      <label>When alerted<input type="date" value={form.alertedWhen ?? ''} onChange={(event) => setForm({ ...form, alertedWhen: event.target.value })}/></label>
      <div className="wide"><button>Save restricted record</button></div>
    </form>
  </div>;
}

function SafeguardingLookup() {
  const message = useNotice();
  const [caseId, setCaseId] = useState('');
  const [active, setActive] = useState('');
  return <section><PageTitle title="Restricted safeguarding records" subtitle="Enter the case record number to open its restricted safeguarding record."/><Messages {...message}/>
    <form className="card form-grid compact" onSubmit={(event) => { event.preventDefault(); message.clear(); setActive(caseId.trim()); }}>
      <label>Case record number<input required placeholder="CR-2026-011" value={caseId} onChange={(event) => setCaseId(event.target.value)}/></label><div className="form-actions"><button>Open restricted record</button></div>
    </form>
    {active && <SafeguardingRecord caseId={active}/>}
  </section>;
}

function Protected({ user, children }: { user: User | null; children: ReactNode }) {
  return user ? <>{children}</> : <Navigate to="/login" replace/>;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    api<{ user: User }>('/auth/me').then((result) => setUser(result.user)).catch(() => setUser(null)).finally(() => setChecking(false));
  }, []);
  const logout = async () => { await api('/auth/logout', send('POST')).catch(() => undefined); setUser(null); };
  if (checking) return <main className="loading">Loading Community Rise CRMS…</main>;
  return <Routes>
    <Route path="/verify/:certificateId" element={<VerifyCertificate/>}/>
    <Route path="/login" element={user ? <Navigate to="/" replace/> : <Login onLogin={setUser}/>}/>
    <Route path="*" element={<Protected user={user}><Shell user={user!} onLogout={() => void logout()}>
      <Routes>
        <Route path="/" element={<Dashboard/>}/>
        <Route path="/cases" element={<Cases/>}/>
        <Route path="/cases/import" element={user?.role === 'safeguarding_lead' ? <Navigate to="/" replace/> : <ImportPdf user={user!}/>}/>
        <Route path="/cases/:id" element={<CaseEditor user={user!}/>}/>
        <Route path="/users" element={user?.role === 'admin' ? <UsersPage/> : <Navigate to="/" replace/>}/>
        <Route path="/certificates" element={user?.role === 'admin' ? <Certificates/> : <Navigate to="/" replace/>}/>
        <Route path="/reports" element={user?.role === 'admin' ? <Reports/> : <Navigate to="/" replace/>}/>
        <Route path="/settings" element={user?.role === 'admin' ? <Settings/> : <Navigate to="/" replace/>}/>
        <Route path="/audit" element={user?.role === 'admin' ? <Audit/> : <Navigate to="/" replace/>}/>
        <Route path="/safeguarding" element={user?.role === 'safeguarding_lead' ? <SafeguardingLookup/> : <Navigate to="/" replace/>}/>
        <Route path="*" element={<Navigate to="/" replace/>}/>
      </Routes>
    </Shell></Protected>}/>
  </Routes>;
}

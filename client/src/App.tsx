import { FormEvent, ReactNode, useEffect, useState } from 'react';
import { Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom';

type User = { id: number | string; email: string; role: 'admin' | 'staff' };
type FileInfo = { id: number | string; type: 'form' | 'certificate'; originalName: string; mimeType: string; size: number };
type RecordDetail = { id: number | string; crId: string; name: string; files: FileInfo[] };
type RecordRow = { id: number | string; crId: string; name: string; hasForm: boolean; certificateCount: number };
type UserRow = { id: number | string; email: string; role: 'admin' | 'staff'; active: boolean };

// ---------------------------------------------------------------- helpers

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const CR_ID_PATTERN = /^CR-\d{4}-\d{3,}$/;
const cleanCrId = (value: string) => value.replace(/\s+/g, '').toUpperCase();

/** Calls the API. Errors become friendly messages with the request ID; a 401 signs the user out. */
async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === 'string') headers.set('Content-Type', 'application/json');
  const response = await fetch(`/api${path}`, { ...init, headers, credentials: 'include' });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string; requestId?: string };
    if (response.status === 401 && path !== '/auth/login') window.dispatchEvent(new Event('crms:signed-out'));
    const requestId = body.requestId ?? response.headers.get('X-Request-ID');
    throw new Error(`${body.error ?? `Something went wrong (${response.status}).`}${requestId ? ` (Request ID: ${requestId})` : ''}`);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

function Message({ error, notice }: { error?: string; notice?: string }) {
  return <>{notice && <p className="notice" role="status">{notice}</p>}{error && <p className="error" role="alert">{error}</p>}</>;
}

// ---------------------------------------------------------------- login and layout

function Login({ onLogin }: { onLogin: (user: User) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try { onLogin((await api<{ user: User }>('/auth/login', json('POST', { email, password }))).user); }
    catch (reason) { setError(errorText(reason)); }
    finally { setBusy(false); }
  };
  return <main className="login-page">
    <form className="card login-card" onSubmit={submit}>
      <div className="brand-mark">CR</div>
      <h1>Community Rise records</h1>
      <Message error={error} />
      <label>Email<input type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
      <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
      <button disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
  </main>;
}

function Layout({ user, onSignOut, children }: { user: User; onSignOut: () => void; children: ReactNode }) {
  return <div className="app">
    <header className="topbar">
      <Link to="/" className="brand"><span className="brand-mark small">CR</span>Community Rise records</Link>
      <nav>
        <Link to="/">Home</Link>
        <Link to="/records/new">New record</Link>
        {user.role === 'admin' && <Link to="/users">Users</Link>}
        <span className="muted-light">{user.email}</span>
        <button className="secondary small" onClick={onSignOut}>Sign out</button>
      </nav>
    </header>
    <main className="content">{children}</main>
  </div>;
}

// ---------------------------------------------------------------- home: search and list

function Home() {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [records, setRecords] = useState<RecordRow[]>();
  useEffect(() => { api<RecordRow[]>('/records').then(setRecords).catch((reason) => setError(errorText(reason))); }, []);

  const search = async (event: FormEvent) => {
    event.preventDefault();
    const crId = cleanCrId(query);
    if (!CR_ID_PATTERN.test(crId)) return setError('Use the format CR-2026-011');
    try {
      const record = await api<RecordDetail>(`/records/by-cr-id/${encodeURIComponent(crId)}`);
      navigate(`/records/${record.id}`);
    } catch (reason) { setError(errorText(reason)); }
  };

  return <>
    <form className="card search" onSubmit={search}>
      <label>Enter CR ID<input autoFocus placeholder="CR-2026-011" value={query} onChange={(event) => { setQuery(event.target.value); setError(''); }} /></label>
      <button>Find record</button>
    </form>
    <Message error={error} />
    <section className="card">
      <div className="row-between"><h2>All records</h2><Link className="button" to="/records/new">New record</Link></div>
      {!records ? <p className="muted">Loading…</p> : records.length === 0 ? <p className="muted">No records yet.</p> :
        <div className="table-scroll"><table>
          <thead><tr><th>CR ID</th><th>Name</th><th>Form</th><th>Certificates</th></tr></thead>
          <tbody>{records.map((record) => <tr key={record.id}>
            <td><Link to={`/records/${record.id}`}>{record.crId}</Link></td>
            <td>{record.name}</td>
            <td>{record.hasForm ? 'Yes' : 'No'}</td>
            <td>{record.certificateCount}</td>
          </tr>)}</tbody>
        </table></div>}
    </section>
  </>;
}

// ---------------------------------------------------------------- record view

function FilePreview({ file }: { file: FileInfo }) {
  const url = `/api/files/${file.id}`;
  return <figure className="file">
    {file.mimeType === 'application/pdf'
      ? <iframe src={url} title={file.originalName} />
      : <img src={url} alt={file.originalName} />}
    <figcaption><span>{file.originalName} · {Math.max(1, Math.round(file.size / 1024))} KB</span><a className="button secondary small" href={`${url}?download=1`}>Download</a></figcaption>
  </figure>;
}

function RecordView() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [record, setRecord] = useState<RecordDetail>();
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  useEffect(() => { api<RecordDetail>(`/records/${id}`).then(setRecord).catch((reason) => setError(errorText(reason))); }, [id]);
  if (!record) return <Message error={error || undefined} notice={error ? undefined : 'Loading…'} />;

  const form = record.files.find((file) => file.type === 'form');
  const certificates = record.files.filter((file) => file.type === 'certificate');
  const remove = async () => {
    try {
      await api(`/records/${record.id}`, { method: 'DELETE' });
      navigate('/', { replace: true });
    } catch (reason) { setError(errorText(reason)); setConfirming(false); }
  };

  return <>
    <div className="row-between">
      <div><p className="eyebrow">CR ID</p><h1>{record.crId}</h1><p className="lead">{record.name}</p></div>
      <div className="actions">
        <Link className="button" to={`/records/${record.id}/edit`}>Edit</Link>
        <button className="danger" onClick={() => setConfirming(true)}>Delete</button>
      </div>
    </div>
    <Message error={error} />
    {confirming && <div className="card confirm" role="alertdialog" aria-labelledby="confirm-title">
      <p id="confirm-title"><strong>Are you sure?</strong> This deletes {record.crId} and its {record.files.length} file{record.files.length === 1 ? '' : 's'}. It can’t be undone.</p>
      <div className="actions"><button className="danger" onClick={() => void remove()}>Yes, delete</button><button className="secondary" onClick={() => setConfirming(false)}>Cancel</button></div>
    </div>}
    <section className="card"><h2>Completed form</h2>{form ? <FilePreview file={form} /> : <p className="muted">No form uploaded.</p>}</section>
    <section className="card"><h2>Certificates ({certificates.length})</h2>
      {certificates.length ? <div className="file-grid">{certificates.map((file) => <FilePreview key={file.id} file={file} />)}</div> : <p className="muted">No certificates uploaded.</p>}
    </section>
  </>;
}

// ---------------------------------------------------------------- new / edit record

function RecordForm() {
  const { id } = useParams();
  const navigate = useNavigate();
  const editing = Boolean(id);
  const [existing, setExisting] = useState<RecordDetail>();
  const [crId, setCrId] = useState('');
  const [name, setName] = useState('');
  const [form, setForm] = useState<File | null>(null);
  const [certificates, setCertificates] = useState<File[]>([]);
  const [removeIds, setRemoveIds] = useState<Array<number | string>>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!id) return;
    api<RecordDetail>(`/records/${id}`).then((record) => { setExisting(record); setCrId(record.crId); setName(record.name); })
      .catch((reason) => setError(errorText(reason)));
  }, [id]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    const cleaned = cleanCrId(crId);
    if (!CR_ID_PATTERN.test(cleaned)) return setError('Use the format CR-2026-011');
    const tooBig = [form, ...certificates].find((file) => file && file.size > MAX_FILE_BYTES);
    if (tooBig) return setError(`"${tooBig.name}" is bigger than 10 MB.`);
    const body = new FormData();
    body.append('crId', cleaned);
    body.append('name', name);
    if (form) body.append('form', form);
    certificates.forEach((file) => body.append('certificates', file));
    if (removeIds.length) body.append('removeFileIds', removeIds.join(','));
    setBusy(true);
    try {
      const saved = await api<RecordDetail>(editing ? `/records/${id}` : '/records', { method: editing ? 'PUT' : 'POST', body });
      navigate(`/records/${saved.id}`);
    } catch (reason) { setError(errorText(reason)); } finally { setBusy(false); }
  };

  if (editing && !existing) return <Message error={error || undefined} notice={error ? undefined : 'Loading…'} />;
  const currentForm = existing?.files.find((file) => file.type === 'form');
  const currentCertificates = existing?.files.filter((file) => file.type === 'certificate') ?? [];
  const toggleRemove = (fileId: number | string) => setRemoveIds((ids) => (ids.includes(fileId) ? ids.filter((item) => item !== fileId) : [...ids, fileId]));

  return <form className="card record-form" onSubmit={save}>
    <h1>{editing ? `Edit ${existing?.crId}` : 'New record'}</h1>
    <Message error={error} />
    <label>CR ID<input required placeholder="CR-2026-011" value={crId} onChange={(event) => setCrId(event.target.value)} />
      <small>Format CR-2026-011. Lower case and spaces are fine.</small></label>
    <label>Name<input required maxLength={200} value={name} onChange={(event) => setName(event.target.value)} /></label>

    <fieldset>
      <legend>Completed support record form</legend>
      {currentForm && <p className="muted">Current form: {currentForm.originalName}. Choosing a new file replaces it.</p>}
      <input type="file" aria-label="Form file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" onChange={(event) => setForm(event.target.files?.[0] ?? null)} />
    </fieldset>

    <fieldset>
      <legend>Certificates</legend>
      {currentCertificates.length > 0 && <ul className="plain">{currentCertificates.map((file) => <li key={file.id}>
        <label className="inline"><input type="checkbox" checked={removeIds.includes(file.id)} onChange={() => toggleRemove(file.id)} />
          Remove <span className={removeIds.includes(file.id) ? 'struck' : ''}>{file.originalName}</span></label>
      </li>)}</ul>}
      <input type="file" aria-label="Certificate files" multiple accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" onChange={(event) => setCertificates(Array.from(event.target.files ?? []))} />
      <small className="muted">{editing ? 'Files you choose here are added.' : 'You can choose several files.'} PDF, JPG or PNG, up to 10 MB each.</small>
    </fieldset>

    <div className="actions">
      <button disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      <Link className="button secondary" to={editing ? `/records/${id}` : '/'}>Cancel</Link>
    </div>
  </form>;
}

// ---------------------------------------------------------------- users (admin only)

function Users({ me }: { me: User }) {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [draft, setDraft] = useState({ email: '', role: 'staff', password: '' });
  const [resetFor, setResetFor] = useState<number | string>();
  const [newPassword, setNewPassword] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const reload = () => api<UserRow[]>('/users').then(setUsers).catch((reason) => setError(errorText(reason)));
  useEffect(() => { void reload(); }, []);
  const run = async (action: () => Promise<unknown>, done: string) => {
    setError(''); setNotice('');
    try { await action(); setNotice(done); await reload(); return true; } catch (reason) { setError(errorText(reason)); return false; }
  };

  return <>
    <h1>Users</h1>
    <Message error={error} notice={notice} />
    <form className="card inline-form" onSubmit={async (event) => {
      event.preventDefault();
      if (await run(() => api('/users', json('POST', draft)), `${draft.email} added.`)) setDraft({ email: '', role: 'staff', password: '' });
    }}>
      <h2>Add a user</h2>
      <label>Email<input type="email" required value={draft.email} onChange={(event) => setDraft({ ...draft, email: event.target.value })} /></label>
      <label>Role<select value={draft.role} onChange={(event) => setDraft({ ...draft, role: event.target.value })}><option value="staff">Staff</option><option value="admin">Admin</option></select></label>
      <label>Temporary password (12+ characters)<input type="password" minLength={12} required autoComplete="new-password" value={draft.password} onChange={(event) => setDraft({ ...draft, password: event.target.value })} /></label>
      <button>Add user</button>
    </form>
    <section className="card"><div className="table-scroll"><table>
      <thead><tr><th>Email</th><th>Role</th><th>Status</th><th>Manage</th></tr></thead>
      <tbody>{users.map((user) => <tr key={user.id}>
        <td>{user.email}</td><td>{user.role}</td><td>{user.active ? 'Active' : 'Deactivated'}</td>
        <td>
          {resetFor === user.id ? <form className="inline" onSubmit={async (event) => {
            event.preventDefault();
            if (await run(() => api(`/users/${user.id}`, json('PATCH', { password: newPassword })), `Password reset for ${user.email}.`)) setResetFor(undefined);
          }}>
            <input type="password" aria-label="New password" placeholder="New password (12+)" minLength={12} required autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} />
            <button className="small">Save</button><button type="button" className="secondary small" onClick={() => setResetFor(undefined)}>Cancel</button>
          </form> : <button className="link" onClick={() => { setResetFor(user.id); setNewPassword(''); }}>Reset password</button>}
          {String(user.id) !== String(me.id) && <button className="link" onClick={() => void run(
            () => api(`/users/${user.id}`, json('PATCH', { active: !user.active })), `${user.email} ${user.active ? 'deactivated' : 'reactivated'}.`,
          )}>{user.active ? 'Deactivate' : 'Reactivate'}</button>}
        </td>
      </tr>)}</tbody>
    </table></div></section>
  </>;
}

// ---------------------------------------------------------------- app

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    api<{ user: User }>('/auth/me').then((result) => setUser(result.user)).catch(() => setUser(null)).finally(() => setChecking(false));
    const signedOut = () => setUser(null);
    window.addEventListener('crms:signed-out', signedOut);
    return () => window.removeEventListener('crms:signed-out', signedOut);
  }, []);
  const signOut = async () => { await api('/auth/logout', { method: 'POST' }).catch(() => undefined); setUser(null); };

  if (checking) return <main className="content">Loading…</main>;
  if (!user) return <Routes><Route path="*" element={<Login onLogin={setUser} />} /></Routes>;
  return <Layout user={user} onSignOut={() => void signOut()}>
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/records/new" element={<RecordForm />} />
      <Route path="/records/:id" element={<RecordView />} />
      <Route path="/records/:id/edit" element={<RecordForm />} />
      <Route path="/users" element={user.role === 'admin' ? <Users me={user} /> : <Navigate to="/" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  </Layout>;
}

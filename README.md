# Community Rise Charity Record Management System

A local-first case management application for Community Rise (registered charity no. 1220618). It includes a React/Vite client, Express API, PostgreSQL migrations, role-based access, encrypted case text and document storage, paper/PDF workflows, certificates, aggregate reporting, audit events and retention tools.

## Requirements

- Node.js 20.19+ (Node.js 22+ recommended)
- npm 10+
- PostgreSQL 14+

## Local setup

1. Create a PostgreSQL database and user, for example:

   ```sh
   createdb community_rise_crms
   ```

2. Copy `.env.example` to `.env` in the project root. The server also accepts `server/.env` (which takes precedence) or an explicit `ENV_FILE` path. Set `DATABASE_URL` to your PostgreSQL connection string. For the default local setup, `postgresql:///community_rise_crms` uses your current macOS account's PostgreSQL role. Generate independent secrets:

   ```sh
   openssl rand -base64 32
   openssl rand -hex 48
   ```

   Put the first value in `ENCRYPTION_KEY` and the second in `JWT_SECRET`. `ENCRYPTION_KEY` must decode to exactly 32 bytes. Change all seed passwords before using the app beyond local development.

3. Install dependencies, apply migrations, seed fictional data, then run the configuration check:

   ```sh
   npm install
   npm run migrate
   npm run seed
   npm run check
   ```

4. Start the API and client:

   ```sh
   npm run dev
   ```

   Open <http://localhost:5173>. The API listens on <http://localhost:3000>.

The app loads `server/.env` first if present, then the project-root `.env` for values not already set (or uses `ENV_FILE` if set). Migrations are recorded in `schema_migrations`. `npm run check` reports the status of environment settings, PostgreSQL, migrations, the users table, and the bcrypt-hashed seed admin. Uploaded files are written to `UPLOAD_DIR`, outside the public web root, and encrypted using the application encryption key.

### Open the app from another device on your local network

1. Find the Mac's current LAN IP, for example:

   ```sh
   ipconfig getifaddr en0
   ```

2. Add both origins to `CLIENT_URL` in the `.env` file:

   ```env
   CLIENT_URL=http://localhost:5173,http://192.168.1.141:5173
   ```

   Replace `192.168.1.141` with the IP reported by your Mac. Restart `npm run dev` after changing the setting.

3. Ensure the Mac and phone/tablet are on the same network and allow incoming connections to Vite port `5173` in the macOS firewall if prompted. Open `http://<MAC-LAN-IP>:5173` on the other device. Vite listens on network interfaces and proxies `/api` to the local Express server on port `3000`; the browser does not need to call the API directly.

If CORS rejects a request, the API log prints the rejected origin beside its request ID. Add that exact scheme, host and port to `CLIENT_URL`, then restart the API; do not use a wildcard origin.

The local HTTP session cookie uses `SameSite=Lax` and does not set `Secure` outside production. Production deployments must use HTTPS.

## Seed accounts

The seed command creates fictional records only:

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@communityrise.local` | Value of `SEED_ADMIN_PASSWORD` |
| Safeguarding lead | `safeguarding@communityrise.local` | Value of `SEED_SAFEGUARDING_PASSWORD` |
| Support worker | `jordan@communityrise.local` | Value of `SEED_WORKER_PASSWORD` |
| Support worker | `taylor@communityrise.local` | Value of `SEED_WORKER_PASSWORD` |

For a fresh local `.env.example` copy, those passwords initially default to `ChangeMeAdmin!2026`, `ChangeMeSafe!2026`, and `ChangeMeWorker!2026` respectively. Change them before running the seed command outside an isolated local development environment.

Seed worker IDs are `SW-001` and `SW-002`. The five sample cases are `CR-2026-011` through `CR-2026-015`, with support logs, outcomes and one participation certificate (`CERT-2026-001`). Seed passwords are read from `.env`; they are not hard-coded into user records.

## Tests and build

The server tests are PostgreSQL integration tests. Run migrations and seed the configured test database first, then:

```sh
npm test
npm run build
```

Tests create temporary worker/case rows and remove those rows afterward; the yearly counter remains advanced so allocated IDs are not reused. For safe isolation, point `DATABASE_URL` at a dedicated test database.

## Importing completed PDF forms

**Cases › Import a completed PDF form** reads three versions of the paper form: the CRMS-generated form (A), the original 4-page `CR_Form.pdf` (B), and the 2-page `CR_Form_Short.pdf` (C, in both its 8×5 and 6×8 support-log layouts). The version is detected from the field names. The mappings are in `server/src/pdf/formMappings.js`.

- The worker sees every imported value on a review screen and can correct it there. Nothing is saved until they confirm.
- Dates are read as UK dates (DD/MM/YYYY, DD-MM-YYYY, D/M/YY). A date that can't be read is left empty, with a warning.
- The form's case ID is kept only if it is in the `CR-YYYY-NNN` format and not already used. A case ID reserved for paper is filled in. Any other case ID gets a new one, with a warning.
- Support-log columns the CRMS has no field for (minutes, £ value, evidence ref…) go into the log entry's notes.
- A PDF with no fillable fields (printed, flattened or scanned) can be attached to a case as a scanned form instead.
- Each import writes the PDF's field names (never their values) to the API log, with the request ID.

Test fixtures with made-up data are in `server/fixtures/pdf`. To rebuild them, run `node scripts/build-pdf-fixtures.js` in `server`.

## Roles

- **Admin:** manage workers and safeguarding leads, access all cases, issue/revoke certificates, configure case numbering and retention, view audit events, and run aggregate reports.
- **Support worker:** access only their assigned cases and case files; create/update case details, support logs and outcomes.
- **Safeguarding lead:** access safeguarding records through the restricted-record lookup. Safeguarding details are encrypted in a separate table.

All API routes except login and public certificate verification require a valid session. The session cookie is HTTP-only, same-site lax, and renewed on authenticated activity with a 30-minute idle expiry. Unexpected server errors are logged with a request ID; the UI displays that ID without exposing stack traces.

## Data handling notes

- Case form content, support logs, outcomes, safeguarding details, certificate details and uploaded scans use AES-256-GCM encryption at rest. The key must be backed up securely; without it encrypted data cannot be recovered.
- Case IDs and certificate numbers are allocated transactionally with PostgreSQL conflict locks/counters and are not recycled when case content is deleted.
- Reports and CSV exports contain counts only. Avoid adding names, contact details or case free text to report output.
- Scanned attachments are restricted by file type and size and can only be downloaded by users who can access that case.
- Safeguarding detail routes are restricted to the safeguarding-lead role. The ordinary case record contains only a restricted-record reference and alert information.
- Set a suitable retention period with the admin settings page and review closed records before deleting their content.

This application is a starting point, not a substitute for a Data Protection Impact Assessment, safeguarding procedures, access reviews, backups, incident response, and operational security review before real personal data is entered.

## Deployment outline (Render or VPS)

1. Provision PostgreSQL with encrypted storage, network restrictions, automated backups and a tested restore process.
2. Deploy the server and client over HTTPS. Configure the reverse proxy to serve the built `client/dist` assets and route `/api` requests to the Express service; set `CLIENT_URL` to the exact HTTPS browser origin.
3. Configure `DATABASE_URL`, unique `ENCRYPTION_KEY`, unique `JWT_SECRET`, `UPLOAD_DIR`, `MAX_UPLOAD_BYTES`, and strong seed passwords as managed secrets. Keep the upload directory on private persistent storage, not a public/static directory.
4. Run `npm ci`, `npm run migrate`, and `npm run seed` as controlled deployment steps. Do not run the seed command on every application startup.
5. Restrict database and upload storage access, enforce TLS, rotate credentials, monitor audit and server logs, and regularly test backups. Use a managed secrets store and limit production access to authorized operators.

The development server is not itself a production reverse proxy. Configure your hosting platform to provide HTTPS, persistent private file storage and the `/api` routing described above.

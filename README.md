# Community Rise records

A small, private app for Community Rise staff. Each record has:

1. a **CR ID**, typed in by staff in the format `CR-2026-011`
2. the person's **name**
3. the completed **support record form** (PDF, JPG or PNG)
4. any number of **certificates** (PDF, JPG or PNG)

Staff sign in, find a record by its CR ID, preview or download its files, and create, edit or delete records. Admins can also manage user accounts.

Stack: React (Vite) + Express + PostgreSQL.

> The full case-management version of this app is on the git branch `main` (tag `full-crms`). This simple version is on the branch `simple-crms`.

## Requirements

- Node.js 20.19 or newer (22+ recommended) and npm 10+
- PostgreSQL 14 or newer

## Set up

1. Create the database:

   ```sh
   createdb community_rise_crms
   ```

2. Copy `.env.example` to `.env` in the project folder. Every setting is explained in that file. At least:
   - set `JWT_SECRET` to a long random value (`openssl rand -hex 48`)
   - set `DATABASE_URL` if your database isn't the local default
   - change `SEED_ADMIN_PASSWORD` and `SEED_STAFF_PASSWORD`

3. Install, create the tables, add the sample data and check the setup:

   ```sh
   npm install
   npm run migrate
   npm run seed
   npm run check
   ```

## Run

```sh
npm run dev
```

Open <http://localhost:5173>. The API runs on port 3000; the Vite dev server forwards `/api` to it, so you only ever open port 5173.

### Default logins (from `npm run seed`)

| Role  | Email                       | Password                          |
| ----- | --------------------------- | --------------------------------- |
| Admin | `admin@communityrise.local` | the value of `SEED_ADMIN_PASSWORD` |
| Staff | `staff@communityrise.local` | the value of `SEED_STAFF_PASSWORD` |

With an unchanged `.env.example` these are `ChangeMeAdmin!2026` and `ChangeMeStaff!2026`. **Change them before entering real data.** Running the seed again resets these two accounts to the seed passwords.

The seed also adds three fictional records, `CR-2026-011` to `CR-2026-013`, with sample forms and certificates.

### Create or reset an admin

```sh
npm run create-admin
```

It asks for an email and a password (hidden, at least 10 characters) and makes that user an active admin. It creates the user if they don't exist, and otherwise sets the new password. It uses `DATABASE_URL` from `.env`. To create an admin on Render from your own computer:

```sh
DATABASE_URL='<Render External Database URL>?sslmode=require' npm run create-admin
```

## Open the app from another device on the same network

1. Find this computer's network address (macOS):

   ```sh
   ipconfig getifaddr en0
   ```

2. Make sure that address, with port 5173, is in `CLIENT_URL` in `.env`, for example:

   ```env
   CLIENT_URL=http://localhost:5173,http://192.168.1.141:5173
   ```

3. Restart `npm run dev`. On the phone or tablet (same Wi-Fi), open `http://192.168.1.141:5173`. If macOS asks whether to allow incoming connections for Node, allow it.

If sign-in fails from another device, the API log prints the rejected address next to a request ID. Add that exact address to `CLIENT_URL` and restart. The dev server always uses port 5173. If something else is using that port it stops with an error rather than switching to another port that `CLIENT_URL` wouldn't allow.

## Using the app

- **Home:** type a CR ID in **Enter CR ID** (lower case and spaces are fine, e.g. `cr-2026-011`). Below it is the list of all records, newest first.
- **Record:** shows the name, a preview of the form and every certificate, each with a **Download** button, plus **Edit** and **Delete** (Delete asks "Are you sure?" first).
- **New / Edit record:** CR ID, name, form and certificates. When editing, a new form replaces the old one, new certificates are added, and ticked certificates are removed. The CR ID can be corrected; the same checks apply.
- **Users** (admins only): add users, reset passwords, deactivate or reactivate accounts.

CR ID rules: `CR-` + four-digit year + `-` + three or more digits (`CR-2026-011`, `CR-2026-1000`). It is saved in upper case without spaces and must be unique ("CR-2026-011 is already used"). Anything else gets "Use the format CR-2026-011".

## Security

- Everything except signing in needs a logged-in user; files can only be viewed or downloaded when logged in. Nothing is public.
- Passwords are hashed with bcrypt. Sessions are an httpOnly, `SameSite=Lax` cookie with a 30-minute idle timeout; the cookie is `Secure` only when `NODE_ENV=production` (use HTTPS there).
- Sign-in is rate-limited (10 attempts per 15 minutes per address). `helmet` sets security headers. All SQL is parameterised.
- Uploads must be PDF, JPG or PNG. This is checked from the file's contents, not its name. Each file can be up to 10 MB. Files are stored in `UPLOAD_DIR` under random names, outside the web root.
- Server errors are logged in full with a request ID. The screen shows a short message with that request ID, never a stack trace.
- Files are stored as uploaded, not encrypted. Keep `UPLOAD_DIR` and the database on encrypted, backed-up storage.

## Tests and build

The server tests need the PostgreSQL database set up as above (`npm run migrate`). They create their own users and `CR-2099-…` records and remove them afterwards.

```sh
npm test
npm run build
```

## Deploying (Render or similar)

In production one Node service serves both the API (`/api/...`) and the built React app from `client/dist`, on one HTTPS address.

Render web service settings (repo root, branch `simple-crms`):

| Setting | Value |
| --- | --- |
| Build command | `npm ci && npm run build --workspaces --if-present` |
| Start command | `npm start` (creates or updates the database tables first, then starts the server) |
| Environment | `NODE_ENV=production`, `DATABASE_URL`, `JWT_SECRET` (and `UPLOAD_DIR`, see below) |

- The repo's `.npmrc` makes `npm ci` install dev dependencies even when `NODE_ENV=production`; the client build needs TypeScript, a dev dependency.
- `DATABASE_URL`: use the Render database's **Internal Database URL**. An External URL (e.g. for running the seed from your own computer) needs `?sslmode=require` at the end.
- On startup the log says `Database connected` (or a `DATABASE ERROR` line explaining what's wrong) and `Serving frontend from …/client/dist`. If it shows a warning instead, the build didn't produce `client/dist/index.html`.
- `CLIENT_URL` isn't needed: the site and API share one address.
- **Uploaded files need a persistent disk.** A Render service's own disk is wiped on every deploy and restart. Add a Render Disk (e.g. mounted at `/var/data`) and set `UPLOAD_DIR=/var/data/uploads`. Use a managed PostgreSQL with backups.
- To create the first logins on Render, run the seed once from your own computer against the Render database, with your own passwords:
  `DATABASE_URL='<External Database URL>?sslmode=require' SEED_ADMIN_PASSWORD='…' SEED_STAFF_PASSWORD='…' npm run seed -- --users-only`
  `--users-only` creates just the two logins (no sample records). Change the passwords after the first login.

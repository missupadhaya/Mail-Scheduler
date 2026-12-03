# Scheduled Email Greeting & Notification System

A Node.js / Express / MongoDB app that sends greeting and notification emails on a schedule. Upload contacts from Excel/CSV, write templates with `{{placeholders}}`, schedule daily / weekly / one-time sends in any time zone, and watch delivery in a built-in web UI.

- **Auth:** JWT access (15 min) + refresh (7 days) tokens, bcrypt password hashing, `user` / `admin` roles
- **Contacts:** `.xlsx` / `.csv` import with per-row validation, de-duplication and an error report
- **Templates:** placeholder rendering, HTML escaping, automatic unsubscribe footer, 3 defaults per user
- **Scheduling:** cron-driven engine with IANA time zones and DST-correct UTC math
- **Sending:** MongoDB-backed job queue, batched SMTP sending, retries with exponential backoff
- **Observability:** per-recipient delivery logs and per-run stats
- **UI:** single-page app in `public/` (no build step), served at `http://localhost:3000`

---

## 1. Quick start

**Prerequisites:** Node.js 22+ (developed on Node 26), a MongoDB instance (local or Atlas), and SMTP credentials for sending.

```bash
npm install
cp .env.example .env        # Windows PowerShell: Copy-Item .env.example .env
# edit .env: set MONGODB_URI, the JWT secrets and the SMTP_* values
npm run dev                 # nodemon, auto-restart   (or: npm start)
```

Open <http://localhost:3000>, sign up (you get 3 default templates), upload `samples/sample_contacts.xlsx`, create a schedule and press **Send now**.

> **No SMTP server handy?** Use a catch-all test inbox such as [Ethereal](https://ethereal.email), [Mailtrap](https://mailtrap.io) or a local [MailHog](https://github.com/mailhog/MailHog) (`SMTP_HOST=localhost`, `SMTP_PORT=1025`, leave user/pass blank). Nothing leaves your machine.

### Making an admin
Signup always creates a `user`. Promote one in the Mongo shell:

```js
db.users.updateOne({ email: "you@example.com" }, { $set: { role: "admin" } })
```
Admins can call `GET /auth/users`, see every user's delivery logs (`GET /logs`) and read any schedule's stats.

### Existing users without templates
New users get the 3 default templates at signup. To backfill users who have none: `npm run seed:templates`.

---

## 2. Environment variables

`.env` is loaded by `dotenv`. `.env.example` lists every variable with dummy values.

| Variable | Required | Description |
|---|---|---|
| `PORT` | no (3000) | HTTP port |
| `MONGODB_URI` | **yes** | e.g. `mongodb://127.0.0.1:27017/scheduled_email_system` |
| `JWT_ACCESS_SECRET` | **yes** | signs 15-minute access tokens |
| `JWT_REFRESH_SECRET` | **yes** | signs 7-day refresh tokens |
| `JWT_UNSUBSCRIBE_SECRET` | recommended | signs unsubscribe links; falls back to `<JWT_ACCESS_SECRET>:unsubscribe`. Kept separate so a link can never be used as an access token |
| `SMTP_HOST`, `SMTP_PORT` | **yes** | SMTP server. Port 465 uses implicit TLS, anything else STARTTLS |
| `SMTP_USER`, `SMTP_PASS` | if your server needs auth | SMTP credentials |
| `BASE_URL` | **yes** | public URL used to build unsubscribe links, e.g. `https://mail.example.com` |
| `MAIL_FROM` | no | "From" address; defaults to `SMTP_USER`. Set it if your SMTP username is not an email address |
| `ENABLE_JOBS` | no | `false` starts an API-only instance (no scheduler / worker) |
| `LOG_LEVEL` | no | winston level (`debug` in dev, `info` in production) |
| `NODE_ENV` | no | `test` disables the background jobs; `production` hides internal error messages |

Use long random values for the three JWT secrets in any real deployment. **Never commit `.env`** (it is in `.gitignore`).

---

## 3. npm scripts

| Script | What it does |
|---|---|
| `npm start` / `npm run dev` | run the server (`dev` uses nodemon) |
| `npm test` | **everything**: Jest suites, then the database suites |
| `npm run test:db` | only the database-backed suites (see section 8) |
| `npm run generate:sample` | rebuild `samples/sample_contacts.xlsx` (320 rows) |
| `npm run generate:postman` | rebuild `postman_collection.json` |
| `npm run seed:templates` | give the 3 default templates to users who have none |

---

## 4. Architecture

```
                      â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ Express app â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
 Browser (public/) â”€â–¶ â”‚ routes â”€â–¶ middlewares (auth, Joi validate, rate limit)           â”‚
 Postman / API client â”‚   â”€â–¶ controllers (thin) â”€â–¶ services (business logic) â”€â–¶ models   â”‚
                      â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
                                                      â”‚ Mongoose
                                                â”Œâ”€â”€â”€â”€â”€â–¼â”€â”€â”€â”€â”€â”€â”
                                                â”‚  MongoDB   â”‚  users, contacts, templates, schedules,
                                                â””â”€â”€â”€â”€â”€â–²â”€â”€â”€â”€â”€â”€â”˜  jobs (queue), emaillogs
                                                      â”‚
        every minute                        every 5 seconds
  â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”             â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
  â”‚ jobs/scheduler.js   â”‚  enqueue    â”‚ jobs/worker.js           â”‚   SMTP
  â”‚ node-cron           â”‚ â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â–¶ â”‚ claim â†’ send â†’ update    â”‚ â”€â”€â”€â”€â”€â”€â”€â–¶ recipients
  â”‚ finds due schedules â”‚  Job + Log  â”‚ retry w/ backoff         â”‚ (nodemailer)
  â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜             â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
```

Request flow is always **route â†’ middleware â†’ controller â†’ service â†’ model**. Controllers only translate HTTP; all logic lives in `src/services/`, which is what the tests exercise.

### 4.1 Scheduler (`src/jobs/scheduler.js`)
`node-cron` fires every minute. Each tick:

1. Finds active schedules with `nextRunAt <= now`.
2. **Claims** each one with an atomic `findOneAndUpdate` whose filter includes the current `nextRunAt`. It advances `nextRunAt` (strictly into the future, or deactivates a one-time schedule) and sets `lastRunAt`. Only one process can win, so running two app instances never double-fires.
3. Calls `enqueueScheduleRun(schedule, runDate)` with `runDate` = the *scheduled* instant (ISO string), not the wall-clock time of the tick.
4. If enqueueing throws, the claim is rolled back so the next tick retries. If the template was deleted, the schedule is deactivated instead.

A server that was down for days fires a missed schedule **once**, not once per missed run.

### 4.2 Enqueueing and idempotency (`src/services/schedulerService.js`)
`enqueueScheduleRun` selects the schedule owner's contacts (`all`, a `group`, or specific `ids`), **always excluding `unsubscribed: true`**, renders the template per contact and writes, in batches of 500:

- an **EmailLog** (`status: queued`), protected by the unique index `{ scheduleId, contactId, runDate }`
- a **Job** in the queue, protected by an identical unique index

Both are upserts with `$setOnInsert`, so calling it again with the same `runDate` creates nothing. That is what makes restarts, retries and overlapping ticks safe. If a crash left a log without its job, the next call recreates the job; a log already `sent`/`failed` is never re-enqueued.

### 4.3 Job queue and worker (`src/jobs/worker.js`)
The queue is simply the `jobs` collection (`status: pending | processing | completed | failed`).

- Polls every **5 s**. Claims up to **50** due jobs (`status: pending`, `nextAttemptAt <= now`), one atomic `findOneAndUpdate` each (`pending â†’ processing`), so concurrent workers/ticks never get the same job.
- Sends the batch (through a pooled SMTP connection), then waits **1 s** before the next batch of 50 to respect provider rate limits.
- **Success:** job `completed`; log `sent` with `attempts` and `sentAt`.
- **Failure:** `attempts` is incremented and the error stored.

| Failed attempt | Job | Log | Next try |
|---|---|---|---|
| 1 | `pending` | `queued` | +1 minute |
| 2 | `pending` | `queued` | +5 minutes |
| 3 | `failed` | `failed` | never |

  Three attempts in total. The backoff table also contains 15 minutes, which would apply if `MAX_ATTEMPTS` in `worker.js` is raised.
- Before sending, the worker re-checks the contact. If they unsubscribed (or were deleted) after the job was queued, no email is sent and the job/log are marked `failed` with a "Skipped" reason.
- A job stuck in `processing` for more than 10 minutes (process crashed mid-send) is returned to `pending`.

### 4.4 Time zones (`src/utils/scheduleTime.js`)
Uses [`luxon`](https://moment.github.io/luxon/). The `time` ("HH:mm") and `daysOfWeek` are wall-clock values in the schedule's IANA time zone (default `Asia/Kolkata`); `nextRunAt` is stored in **UTC**. DST is handled by luxon: a 09:00 schedule stays at 09:00 local across clock changes, and a local time that does not exist (spring-forward gap) runs at the next valid instant. `0` = Sunday â€¦ `6` = Saturday.

### 4.5 Security notes
- Passwords: bcrypt (10 rounds), max 72 chars, never logged or returned.
- Refresh tokens are stored **hashed** (SHA-256) on the user; logout clears them. One active refresh token per user (a new login replaces the old one).
- Login is rate limited to 5 attempts/minute/IP and gives the same error for unknown email and wrong password.
- Every query is scoped by `userId`; another user's resource returns `404`.
- Template values are HTML-escaped in the HTML email; subjects have newlines stripped (header-injection safe).
- The UI builds the DOM with `textContent` (no `innerHTML` on data) and previews emails in a sandboxed, script-less `<iframe>`.
- Unsubscribe links are signed JWTs with their own secret and `purpose` claim.

---

## 5. Database schema notes

Mongoose models live in `src/models/`.

| Collection | Key fields | Indexes |
|---|---|---|
| **users** | `name`, `email` (unique, lowercase), `passwordHash`, `role` (`user`\|`admin`), `refreshToken` (hashed), `createdAt` | unique `email` |
| **contacts** | `userId`, `name` (default `"there"`), `email` (lowercase), `birthday` (`YYYY-MM-DD`), `group`, `unsubscribed`, `createdAt` | **unique `{ userId, email }`** |
| **templates** | `userId`, `name`, `subject`, `body`, `type` (`greeting`\|`custom`) | |
| **schedules** | `userId`, `templateId`, `type` (`daily`\|`weekly`\|`one-time`), `time`, `daysOfWeek[]`, `sendAt`, `timezone`, `recipientFilter { type: all\|group\|ids, group, contactIds[] }`, `isActive`, `nextRunAt` (UTC), `lastRunAt` | `{ isActive, nextRunAt }` |
| **emaillogs** | `userId`*, `scheduleId`, `contactId`, `runDate` (ISO string), `status` (`queued`\|`sent`\|`failed`), `attempts`, `error`, `sentAt` | **unique `{ scheduleId, contactId, runDate }`**, `{ scheduleId, runDate }`, `{ userId, _id }` |
| **jobs** | `scheduleId`, `contactId`, `userId`, `runDate`, `subject`, `body` (HTML), `text`*, `recipientEmail`, `status` (`pending`\|`processing`\|`completed`\|`failed`), `attempts`, `nextAttemptAt`, `lastError`, `lockedAt`* | **unique `{ scheduleId, contactId, runDate }`**, `{ status, nextAttemptAt }` |

\* additions beyond the original spec: `emaillogs.userId` (cheap per-user log queries), `jobs.text` (plain-text alternative part), `jobs.lockedAt` (stale-job recovery).

`runDate` is a string on purpose: the ISO timestamp of the scheduled run (or of "send now"), which makes it a stable idempotency key and sortable as text.

---

## 6. API overview

All responses are `{ "success": boolean, "data": any, "message": string }`. Protected routes need `Authorization: Bearer <accessToken>`. The full request/response documentation with sample bodies is in **`postman_collection.json`** (section 7).

| Area | Endpoints |
|---|---|
| Health | `GET /health` |
| Auth | `POST /auth/signup`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/users` (admin) |
| Contacts | `POST /contacts/upload`, `GET /contacts`, `PATCH /contacts/:id`, `DELETE /contacts/:id` |
| Templates | `GET /templates`, `POST /templates`, `PUT /templates/:id`, `DELETE /templates/:id`, `POST /templates/:id/preview` |
| Schedules | `GET /schedules`, `POST /schedules`, `PATCH /schedules/:id`, `DELETE /schedules/:id`, `POST /schedules/:id/send-now`, `GET /schedules/:id/stats` |
| Logs | `GET /logs` (`scheduleId`, `status`, `startDate`, `endDate`, `page`, `limit`) |
| Public | `GET /unsubscribe/:token` |

**Contact upload rules** (`POST /contacts/upload`, field `file`): `.xlsx`/`.csv` only, â‰¤ 5 MB, â‰¤ 5,000 data rows; first row is the header (`name`, `email`, `birthday`, `group`, case-insensitive). Each row is validated on its own; bad rows are skipped and reported. Response: `{ total, inserted, duplicates, invalid, errors: [{ row, email, reason }] }` where `row` is the spreadsheet row number. Excel date cells are converted to `YYYY-MM-DD`.

---

## 7. Postman

Import **`postman_collection.json`** (Postman â†’ Import). It contains every endpoint with sample bodies, descriptions and error codes. Bearer auth is set once at collection level using `{{accessToken}}`.

1. *Auth â†’ Sign up*, then *Auth â†’ Log in*. The test script stores `accessToken` / `refreshToken` as collection variables.
2. Run any other request. *List* requests and *Create* requests save `contactId`, `templateId` and `scheduleId` for the following requests.
3. When the token expires (15 min) run *Auth â†’ Refresh token*.

For the upload request, pick `samples/sample_contacts.xlsx` in the `file` field. Regenerate the collection with `npm run generate:postman`.

---

## 8. Tests

```bash
npm test          # all suites
npm run test:db   # only the MongoDB-backed suites
```

| Suite | Runner | Covers |
|---|---|---|
| `tests/auth.test.js` | Jest + Supertest | signup validation (weak password, bad email), duplicate email `409`, no password leakage, login JWT lifetimes, refresh flow, logout invalidation, `401` / `403` protection, login rate limit |
| `tests/contacts.test.js` | Jest + Supertest | CSV/XLSX parsing, case-insensitive headers, default name `"there"`, date handling, duplicate removal (in-file and vs. saved), bad-email error report with row numbers, 5,000-row cap, upload type/size `400`, batching by 500, CRUD scoping |
| `tests/templates.test.js` | Jest + Supertest | `{{name}}` / `{{date}}`, unknown `{{foo}}` removed, HTML escaping, single-pass substitution, unsubscribe footer + signed token, default-template seeding, template CRUD, public unsubscribe |
| `tests/scheduleTime.test.js` | Jest | UTC `nextRunAt` for daily / weekly / one-time across time zones (Kolkata, Kathmandu, New York, Sydney, Aucklandâ€¦), DST changes, weekday-in-zone, year/leap boundaries, "strictly in the future" invariant |
| `tests/ui.test.js` | Jest + jsdom | the real front-end code against a stubbed API: login/signup, automatic token refresh, contacts table (no HTML injection), upload summary, template preview, schedule form payloads (time-zone â†’ UTC), stats, logs summary |
| `tests/db/*.dbtest.js` | Node's built-in runner | **real MongoDB** (in-memory): schedule CRUD, enqueue idempotency and crash healing, scheduler claiming/advancing/one-time/missed runs, worker batching, atomic claims, retry backoff, delivery logs and stats |

**Why two runners?** The MongoDB driver's connection handshake fails inside Jest's sandbox, so the suites that need a real database run with `node --test` (reusing Jest's `expect`). Everything else runs in Jest. The database suites use [`mongodb-memory-server`](https://github.com/typegoose/mongodb-memory-server), which downloads a MongoDB binary on first run and needs **no installed MongoDB**. The first run needs internet access.

Emails are never sent in tests; `mailer.sendMail` is stubbed.

---

## 9. Project structure

```
src/
  app.js, server.js
  config/        db.js, logger.js (winston), mailer.js (nodemailer)
  routes/        auth, contacts, templates, schedules, logs, unsubscribe
  controllers/   thin HTTP layer
  services/      authService, contactService, templateService, scheduleService,
                 schedulerService (enqueue), logService
  models/        User, Contact, Template, Schedule, EmailLog, Job
  jobs/          scheduler.js (cron), worker.js (queue consumer)
  middlewares/   auth, validate (Joi), upload (multer), rateLimiters, errorHandler
  utils/         response, AppError, templateRenderer, scheduleTime, unsubscribeToken, dates, defaultTemplates
public/          index.html, styles.css, app.js   (the UI)
samples/         sample_contacts.xlsx
scripts/         generateSampleContacts, generatePostmanCollection, seedDefaultTemplates
tests/           see section 8
postman_collection.json
```

---

## 10. Assumptions and limitations

- **One SMTP account for everyone.** All users send through the SMTP settings in `.env`; there are no per-user senders.
- **Delivery is at-least-once.** If the process dies after SMTP accepted a message but before the job is marked `completed`, the job is recovered after 10 minutes and the email may be sent twice. The unique indexes prevent duplicates from the *scheduling* side.
- **A hard crash between claiming a schedule and enqueueing its jobs** skips that single run (handled errors are rolled back and retried; a killed process is not).
- **Every send failure is retried**, including permanent ones (e.g. a non-existent mailbox). The job ends `failed` after 3 attempts.
- **Unsubscribe is a plain `GET`** as specified. Mail scanners that prefetch links can unsubscribe a contact; switching to a confirm button + `POST` would avoid that. Unsubscribe links never expire.
- **Birthday** is stored and validated but not yet used by any feature (no automatic birthday emails).
- **One session per user:** logging in elsewhere replaces the stored refresh token. `/auth/refresh` does not rotate the refresh token.
- **Uploads** are limited to 5,000 rows / 5 MB and are processed in memory; only the first worksheet is read. CSV dates must already be `YYYY-MM-DD` (text such as `12/05/1990` is rejected rather than guessed).
- **Contact search** matches name and email only; the group has its own filter.
- **Run dates in the logs** are the scheduled time. The UI's "today" counters use the browser's local day.
- **Schedule type cannot be changed** after creation (create a new one instead).
- **Time zones** must be IANA names (e.g. `Asia/Kolkata`); the UI offers the browser's list.
- Single-process scale: the worker handles ~50 emails per second at most, by design. For heavy volume, run more instances (the atomic claims make that safe) or raise the batch size.

---

## 11. Troubleshooting

| Symptom | Likely cause |
|---|---|
| `Failed to connect to MongoDB` on start | wrong `MONGODB_URI` or MongoDB not running |
| Emails stay `queued`, logs show retry errors | SMTP settings wrong; see `logs/error.log` or the console |
| Unsubscribe links point to `localhost` | set `BASE_URL` to your public URL |
| `429` on login | more than 5 attempts in a minute from one IP |
| Schedules never fire | server started with `NODE_ENV=test` or `ENABLE_JOBS=false` |
| `npm test` slow the very first time | `mongodb-memory-server` is downloading a MongoDB binary |

Logs are written to the console and to `logs/combined.log` / `logs/error.log`.

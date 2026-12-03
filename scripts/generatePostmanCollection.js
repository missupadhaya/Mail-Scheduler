// Generates postman_collection.json (Postman Collection v2.1) in the project root.
// Usage: npm run generate:postman
const fs = require('fs');
const path = require('path');

const json = (o) => JSON.stringify(o, null, 2);
const script = (lines) => [{ listen: 'test', script: { type: 'text/javascript', exec: lines } }];

// opts: { body, query: [[k, v, disabled?]], form, auth (false = public), desc, tests }
const req = (name, method, route, opts = {}) => {
  const segs = route.split('/').filter(Boolean);
  const item = {
    name,
    request: {
      method,
      header: [],
      url: {
        raw: `{{baseUrl}}${route}${opts.query ? '?' + opts.query.filter((q) => !q[2]).map((q) => `${q[0]}=${q[1]}`).join('&') : ''}`,
        host: ['{{baseUrl}}'],
        path: segs,
        ...(opts.query ? { query: opts.query.map(([key, value, disabled]) => ({ key, value, ...(disabled ? { disabled: true } : {}) })) } : {}),
      },
      description: opts.desc || '',
    },
  };
  if (opts.auth === false) item.request.auth = { type: 'noauth' };
  if (opts.body) {
    item.request.header.push({ key: 'Content-Type', value: 'application/json' });
    item.request.body = { mode: 'raw', raw: json(opts.body), options: { raw: { language: 'json' } } };
  }
  if (opts.form) item.request.body = { mode: 'formdata', formdata: opts.form };
  if (opts.tests) item.event = script(opts.tests);
  return item;
};
const folder = (name, description, item) => ({ name, description, item });

const collection = {
  info: {
    name: 'Scheduled Email Greeting & Notification System',
    description:
      'Every endpoint of the API.\n\n**Quick start:** run *Auth > Sign up*, then *Auth > Log in* (saves `accessToken` and `refreshToken` ' +
      'as collection variables). All other requests inherit **Bearer {{accessToken}}** auth. When the access token (15 min) expires, run *Auth > Refresh token*.\n\n' +
      'Every response has the shape `{ "success": boolean, "data": any, "message": string }`.\n\n' +
      'Common errors: `400` validation, `401` missing/invalid token, `403` wrong role, `404` not found (or not yours), `409` duplicate, `429` rate limited.',
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
  },
  auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }] },
  variable: [
    { key: 'baseUrl', value: 'http://localhost:3000' },
    { key: 'accessToken', value: '' },
    { key: 'refreshToken', value: '' },
    { key: 'contactId', value: '' },
    { key: 'templateId', value: '' },
    { key: 'scheduleId', value: '' },
    { key: 'unsubscribeToken', value: '' },
  ],
  item: [
    folder('Health', 'Liveness check.', [
      req('Health check', 'GET', '/health', { auth: false, desc: 'Returns 200 with uptime. No authentication.' }),
    ]),

    folder('Auth', 'Sign up, log in, token refresh, logout. Login is rate limited to 5 attempts per minute per IP.', [
      req('Sign up', 'POST', '/auth/signup', {
        auth: false,
        desc: 'Password: min 8 chars, at least one letter and one number. `201` with the user (never the password hash); `409` if the email exists; `400` on validation errors. The 3 default templates are created for the new user.',
        body: { name: 'Asha Rao', email: 'asha@example.com', password: 'Passw0rd123' },
      }),
      req('Log in', 'POST', '/auth/login', {
        auth: false,
        desc: 'Returns a 15-minute `accessToken` and a 7-day `refreshToken`. `401` on bad credentials; `429` after 5 attempts in a minute. The test script stores both tokens in collection variables.',
        body: { email: 'asha@example.com', password: 'Passw0rd123' },
        tests: [
          "const r = pm.response.json();",
          "if (r.success) { pm.collectionVariables.set('accessToken', r.data.accessToken); pm.collectionVariables.set('refreshToken', r.data.refreshToken); }",
        ],
      }),
      req('Refresh token', 'POST', '/auth/refresh', {
        auth: false,
        desc: 'Exchanges a valid refresh token for a new 15-minute access token. `401` if invalid, expired, or logged out.',
        body: { refreshToken: '{{refreshToken}}' },
        tests: ["const r = pm.response.json();", "if (r.success) pm.collectionVariables.set('accessToken', r.data.accessToken);"],
      }),
      req('Log out', 'POST', '/auth/logout', { desc: 'Invalidates the stored refresh token. Requires a valid access token.' }),
      req('List all users (admin only)', 'GET', '/auth/users', { desc: '`403` for non-admin users. Promote a user by setting `role: "admin"` directly in MongoDB.' }),
    ]),

    folder('Contacts', 'All routes require a bearer token and are scoped to the logged-in user.', [
      req('Upload contacts (.xlsx / .csv)', 'POST', '/contacts/upload', {
        desc:
          'Multipart field **file** (`.xlsx` or `.csv`, max 5 MB, max 5,000 rows). Header row required; columns `name`, `email` (required), `birthday` (YYYY-MM-DD), `group` - case-insensitive.\n\n' +
          'Returns `{ total, inserted, duplicates, invalid, errors: [{ row, email, reason }] }`. Try `samples/sample_contacts.xlsx` (320 rows: 280 valid, 25 duplicates, 15 invalid). `400` for wrong type, oversize, or too many rows.',
        form: [{ key: 'file', type: 'file', src: 'samples/sample_contacts.xlsx' }],
      }),
      req('List contacts', 'GET', '/contacts', {
        desc: 'Paginated. `search` is a case-insensitive partial match on name or email. Returns `{ items, page, limit, total, totalPages }`.',
        query: [['page', '1'], ['limit', '20'], ['search', 'priya', true], ['group', 'Sales', true]],
        tests: ["const r = pm.response.json();", "if (r.success && r.data.items.length) pm.collectionVariables.set('contactId', r.data.items[0]._id);"],
      }),
      req('Update contact (e.g. unsubscribe)', 'PATCH', '/contacts/{{contactId}}', {
        desc: 'Any of `name`, `birthday` (YYYY-MM-DD), `group`, `unsubscribed`. Send `""` or `null` for birthday/group to clear them. `404` if it is not your contact.',
        body: { name: 'Priya S', group: 'Marketing', unsubscribed: true },
      }),
      req('Delete contact', 'DELETE', '/contacts/{{contactId}}', { desc: '`404` if it is not your contact.' }),
    ]),

    folder('Templates', 'Placeholders: {{name}}, {{email}}, {{date}} (e.g. December 2, 2026), {{group}}. Unknown placeholders render as empty text. An unsubscribe footer is appended automatically.', [
      req('List templates', 'GET', '/templates', {
        desc: 'Includes the 3 default greeting templates.',
        tests: ["const r = pm.response.json();", "if (r.success && r.data.length) pm.collectionVariables.set('templateId', r.data[0]._id);"],
      }),
      req('Create template', 'POST', '/templates', {
        desc: '`type` is `greeting` or `custom`. `201` with the template.',
        body: { name: 'Welcome', subject: 'Welcome, {{name}}!', body: '<p>Hi {{name}},</p><p>Glad to have you in {{group}}. Today is {{date}}.</p>', type: 'custom' },
        tests: ["const r = pm.response.json();", "if (r.success) pm.collectionVariables.set('templateId', r.data._id);"],
      }),
      req('Update template', 'PUT', '/templates/{{templateId}}', {
        desc: 'Send any subset of `name`, `subject`, `body`, `type` (at least one).',
        body: { subject: 'Welcome aboard, {{name}}!' },
      }),
      req('Preview template', 'POST', '/templates/{{templateId}}/preview', {
        desc: 'Renders `{ subject, body, text }` for a sample contact: the body fields below, else one of your contacts, else a built-in sample. Values are HTML-escaped in the HTML body.',
        body: { name: 'Priya', email: 'priya@example.com', group: 'Sales' },
      }),
      req('Delete template', 'DELETE', '/templates/{{templateId}}'),
    ]),

    folder('Schedules', 'Times are interpreted in the schedule time zone (default Asia/Kolkata) and stored as UTC `nextRunAt`. Day numbers: 0 = Sunday ... 6 = Saturday.', [
      req('List schedules', 'GET', '/schedules', { desc: 'Includes `templateName`, `nextRunAt`, `lastRunAt`, `isActive`.' }),
      req('Create daily schedule', 'POST', '/schedules', {
        desc: '`recipientFilter.type`: `all`, `group` (+ `group`) or `ids` (+ `contactIds`). Unsubscribed contacts are always skipped.',
        body: { templateId: '{{templateId}}', type: 'daily', time: '09:00', timezone: 'Asia/Kolkata', recipientFilter: { type: 'all' } },
        tests: ["const r = pm.response.json();", "if (r.success) pm.collectionVariables.set('scheduleId', r.data._id);"],
      }),
      req('Create weekly schedule', 'POST', '/schedules', {
        body: { templateId: '{{templateId}}', type: 'weekly', time: '08:30', daysOfWeek: [1, 3, 5], timezone: 'America/New_York', recipientFilter: { type: 'group', group: 'Sales' } },
        tests: ["const r = pm.response.json();", "if (r.success) pm.collectionVariables.set('scheduleId', r.data._id);"],
      }),
      req('Create one-time schedule', 'POST', '/schedules', {
        desc: '`sendAt` must be an ISO timestamp in the future (include an offset or `Z`).',
        body: { templateId: '{{templateId}}', type: 'one-time', sendAt: '2030-01-15T09:00:00+05:30', recipientFilter: { type: 'ids', contactIds: ['{{contactId}}'] } },
        tests: ["const r = pm.response.json();", "if (r.success) pm.collectionVariables.set('scheduleId', r.data._id);"],
      }),
      req('Update / pause / resume schedule', 'PATCH', '/schedules/{{scheduleId}}', {
        desc: 'Edit `templateId`, `time`, `daysOfWeek`, `sendAt`, `timezone`, `recipientFilter`, or set `isActive` to pause (`false`) / resume (`true`, recalculates `nextRunAt`). The type cannot change.',
        body: { isActive: false },
      }),
      req('Send now', 'POST', '/schedules/{{scheduleId}}/send-now', {
        desc: 'Enqueues emails immediately (runDate = now) without changing `nextRunAt`. Returns `{ runDate, total, enqueued, skipped }`.',
      }),
      req('Latest run stats', 'GET', '/schedules/{{scheduleId}}/stats', {
        desc: 'Returns `{ runDate, sent, failed, pending, total }` for the most recent run. Admins can read any schedule.',
      }),
      req('Delete schedule', 'DELETE', '/schedules/{{scheduleId}}'),
    ]),

    folder('Delivery logs', 'Users see logs for their own schedules; admins see everyone\'s.', [
      req('List delivery logs', 'GET', '/logs', {
        desc: 'Filters: `scheduleId`, `status` (`queued`|`sent`|`failed`), `startDate`/`endDate` (ISO date or timestamp, matched against the run time; a date-only `endDate` includes that whole day UTC), `page`, `limit` (max 100).',
        query: [['page', '1'], ['limit', '20'], ['status', 'failed', true], ['scheduleId', '{{scheduleId}}', true], ['startDate', '2026-12-01', true], ['endDate', '2026-12-31', true]],
      }),
    ]),

    folder('Unsubscribe (public)', 'No authentication. The signed token comes from the unsubscribe link in each email.', [
      req('Unsubscribe via email link', 'GET', '/unsubscribe/{{unsubscribeToken}}', {
        auth: false,
        desc: 'Returns an HTML page. `200` unsubscribed, `400` invalid/forged token, `404` contact no longer exists.',
      }),
    ]),
  ],
};

const out = path.join(__dirname, '..', 'postman_collection.json');
fs.writeFileSync(out, JSON.stringify(collection, null, 2) + '\n');
const count = collection.item.reduce((n, f) => n + f.item.length, 0);
console.log(`Wrote ${count} requests in ${collection.item.length} folders to ${out}`);
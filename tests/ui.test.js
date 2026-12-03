/**
 * Front-end tests: loads public/index.html + app.js into jsdom with a stubbed fetch,
 * so the real UI code runs end to end without a browser or a server.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const pub = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
const html = pub('index.html').replace(/<script[^>]*><\/script>/, '');
const appJs = pub('app.js');

const ok = (data) => ({ ok: true, status: 200, json: async () => ({ success: true, data, message: 'OK' }) });
const err = (status, message, data = null) => ({ ok: false, status, json: async () => ({ success: false, data, message }) });

// routes: { 'METHOD /path': (call) => response | array of responses (consumed in order) }
const open = [];
afterEach(() => { open.splice(0).forEach((d) => d.window.close()); }); // stop timers so Jest can exit

const boot = ({ routes = {}, storage = {} } = {}) => {
  const calls = [];
  const dom = new JSDOM(html, {
    url: 'http://localhost:3000/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(), // silence expected console.error from handled failures
    beforeParse(w) {
      Object.entries(storage).forEach(([k, v]) => w.localStorage.setItem(k, v));
      w.confirm = () => true;
      w.fetch = async (url, opts = {}) => {
        const u = new URL(url, 'http://localhost:3000');
        const method = opts.method || 'GET';
        const call = { method, path: u.pathname, query: Object.fromEntries(u.searchParams), headers: opts.headers || {}, body: typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body };
        calls.push(call);
        let h = routes[`${method} ${u.pathname}`];
        if (Array.isArray(h)) h = h.length > 1 ? h.shift() : h[0];
        if (!h) return err(404, `no stub for ${method} ${u.pathname}`);
        return typeof h === 'function' ? h(call) : h;
      };
    },
  });
  open.push(dom);
  dom.window.eval(appJs);
  const w = dom.window;
  const $ = (s, r = w.document) => r.querySelector(s);
  const $$ = (s, r = w.document) => [...r.querySelectorAll(s)];
  const waitFor = async (fn, ms = 2000) => {
    const t0 = Date.now();
    for (;;) {
      try { const v = fn(); if (v) return v; } catch (e) { /* retry */ }
      if (Date.now() - t0 > ms) throw new Error(`waitFor timed out: ${fn}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const type = (el, value) => { el.value = value; el.dispatchEvent(new w.Event('input', { bubbles: true })); el.dispatchEvent(new w.Event('change', { bubbles: true })); };
  return { w, dom, calls, $, $$, waitFor, type };
};

const USER = JSON.stringify({ id: 'u1', name: 'Asha', email: 'a@x.com', role: 'user' });
const loggedIn = { ese_access: 'tok1', ese_refresh: 'ref1', ese_user: USER };
const emptyList = { items: [], page: 1, limit: 10, total: 0, totalPages: 0 };
const baseRoutes = {
  'GET /contacts': ok(emptyList),
  'GET /templates': ok([]),
  'GET /schedules': ok([]),
  'GET /logs': ok({ ...emptyList, limit: 15 }),
};

describe('auth view', () => {
  test('shows login when logged out and app when tokens are stored', () => {
    const a = boot();
    expect(a.$('#auth-view').classList.contains('hidden')).toBe(false);
    expect(a.$('#app-view').classList.contains('hidden')).toBe(true);
    const b = boot({ routes: baseRoutes, storage: loggedIn });
    expect(b.$('#app-view').classList.contains('hidden')).toBe(false);
    expect(b.$('#user-name').textContent).toBe('Asha');
  });

  test('login stores JWTs in localStorage and opens the app', async () => {
    const t = boot({ routes: { ...baseRoutes, 'POST /auth/login': ok({ accessToken: 'A1', refreshToken: 'R1', user: JSON.parse(USER) }) } });
    t.$('#login-form [name=email]').value = 'a@x.com';
    t.$('#login-form [name=password]').value = 'Passw0rd1';
    t.$('#login-form').dispatchEvent(new t.w.Event('submit', { cancelable: true }));
    await t.waitFor(() => !t.$('#app-view').classList.contains('hidden'));
    expect(t.w.localStorage.getItem('ese_access')).toBe('A1');
    expect(t.w.localStorage.getItem('ese_refresh')).toBe('R1');
    expect(t.calls.find((c) => c.path === '/auth/login').body).toEqual({ email: 'a@x.com', password: 'Passw0rd1' });
  });

  test('failed login and duplicate signup show the server message', async () => {
    const t = boot({ routes: { 'POST /auth/login': err(401, 'Invalid email or password'), 'POST /auth/signup': err(409, 'Email already registered') } });
    t.$('#login-form').dispatchEvent(new t.w.Event('submit', { cancelable: true }));
    await t.waitFor(() => t.$('#login-error').textContent === 'Invalid email or password');
    t.$('#show-signup').click();
    t.$('#signup-form').dispatchEvent(new t.w.Event('submit', { cancelable: true }));
    await t.waitFor(() => t.$('#signup-error').textContent === 'Email already registered');
  });
});

describe('automatic token refresh', () => {
  test('expired access token -> refresh -> request retried with the new token', async () => {
    const t = boot({
      storage: loggedIn,
      routes: {
        ...baseRoutes,
        'GET /contacts': [err(401, 'Invalid or expired access token'), ok({ ...emptyList, items: [{ _id: 'c1', name: 'Zed', email: 'z@x.com', unsubscribed: false }], total: 1, totalPages: 1 })],
        'POST /auth/refresh': ok({ accessToken: 'tok2' }),
      },
    });
    await t.waitFor(() => t.$('#tab-contacts table tbody td.mono'));
    const contactCalls = t.calls.filter((c) => c.path === '/contacts');
    expect(contactCalls[0].headers.Authorization).toBe('Bearer tok1');
    expect(contactCalls[1].headers.Authorization).toBe('Bearer tok2');
    expect(t.calls.find((c) => c.path === '/auth/refresh').body).toEqual({ refreshToken: 'ref1' });
    expect(t.w.localStorage.getItem('ese_access')).toBe('tok2');
  });

  test('refresh failure logs the user out', async () => {
    const t = boot({ storage: loggedIn, routes: { ...baseRoutes, 'GET /contacts': err(401, 'expired'), 'POST /auth/refresh': err(401, 'bad') } });
    await t.waitFor(() => !t.$('#auth-view').classList.contains('hidden'));
    expect(t.w.localStorage.getItem('ese_access')).toBeNull();
    expect(t.w.localStorage.getItem('ese_refresh')).toBeNull();
  });
});

describe('contacts tab', () => {
  const evil = { _id: 'c1', name: '<img src=x onerror=alert(1)>', email: 'e@x.com', group: '<b>g</b>', unsubscribed: false };

  test('renders contacts as text (no HTML injection) with Unsubscribe/Delete actions', async () => {
    const t = boot({ storage: loggedIn, routes: { ...baseRoutes, 'GET /contacts': ok({ ...emptyList, items: [evil], total: 1, totalPages: 1 }) } });
    await t.waitFor(() => t.$('#tab-contacts tbody td.mono'));
    expect(t.$('#tab-contacts tbody').textContent).toContain('<img src=x onerror=alert(1)>');
    expect(t.$('#tab-contacts tbody img')).toBeNull();
    expect(t.$('#tab-contacts tbody b')).toBeNull();
    const labels = t.$$('#tab-contacts tbody button').map((b) => b.textContent);
    expect(labels).toEqual(['Unsubscribe', 'Delete']);
  });

  test('Unsubscribe sends PATCH {unsubscribed:true}; Delete sends DELETE', async () => {
    const t = boot({ storage: loggedIn, routes: { ...baseRoutes, 'GET /contacts': ok({ ...emptyList, items: [evil], total: 1, totalPages: 1 }), 'PATCH /contacts/c1': ok({}), 'DELETE /contacts/c1': ok(null) } });
    await t.waitFor(() => t.$('#tab-contacts tbody button'));
    t.$$('#tab-contacts tbody button')[0].click();
    await t.waitFor(() => t.calls.find((c) => c.method === 'PATCH'));
    expect(t.calls.find((c) => c.method === 'PATCH').body).toEqual({ unsubscribed: true });
    t.$$('#tab-contacts tbody button')[1].click();
    await t.waitFor(() => t.calls.find((c) => c.method === 'DELETE'));
  });

  test('search is debounced into the query string', async () => {
    const t = boot({ storage: loggedIn, routes: baseRoutes });
    await t.waitFor(() => t.calls.some((c) => c.path === '/contacts'));
    t.type(t.$('#tab-contacts input[type=search]'), 'priya');
    await t.waitFor(() => t.calls.some((c) => c.query.search === 'priya'));
    expect(t.calls.filter((c) => c.query.search === 'priya')).toHaveLength(1);
  });

  test('dropping a file uploads it and shows the exact summary + error table', async () => {
    const summary = { total: 320, inserted: 280, duplicates: 25, invalid: 15, errors: [{ row: 7, email: 'bad@', reason: 'invalid email format' }] };
    const t = boot({ storage: loggedIn, routes: { ...baseRoutes, 'POST /contacts/upload': ok(summary) } });
    await t.waitFor(() => t.$('.dropzone'));
    const ev = new t.w.Event('drop', { bubbles: true, cancelable: true });
    ev.dataTransfer = { files: [new t.w.File(['email\nx@y.com'], 'c.csv')] };
    t.$('.dropzone').dispatchEvent(ev);
    await t.waitFor(() => t.$('#tab-contacts .stats'));
    const nums = t.$$('#tab-contacts .stats .stat').map((s) => [s.querySelector('span').textContent, s.querySelector('b').textContent]);
    expect(nums).toEqual([['total', '320'], ['inserted', '280'], ['duplicates', '25'], ['invalid', '15']]);
    expect(t.$('#tab-contacts .table-wrap tbody').textContent).toContain('invalid email format');
    const up = t.calls.find((c) => c.path === '/contacts/upload');
    expect(up.body.get('file').name).toBe('c.csv');
    expect(up.headers['Content-Type']).toBeUndefined(); // browser sets the multipart boundary
  });

  test('rejects non-xlsx/csv files client side', async () => {
    const t = boot({ storage: loggedIn, routes: baseRoutes });
    await t.waitFor(() => t.$('.dropzone'));
    const ev = new t.w.Event('drop', { bubbles: true, cancelable: true });
    ev.dataTransfer = { files: [new t.w.File(['x'], 'c.txt')] };
    t.$('.dropzone').dispatchEvent(ev);
    await t.waitFor(() => t.$('#toast').textContent.includes('Only .xlsx or .csv'));
    expect(t.calls.some((c) => c.path === '/contacts/upload')).toBe(false);
  });
});

describe('templates tab', () => {
  const tpls = ['Good morning', 'Happy Friday', 'Have a great week'].map((name, i) => ({ _id: `t${i}`, name, subject: `${name}, {{name}}!`, body: '<p>Hello {{name}}</p>', type: 'greeting' }));

  test('lists the defaults and previews inside a sandboxed iframe', async () => {
    const t = boot({ storage: loggedIn, routes: { ...baseRoutes, 'GET /templates': ok(tpls), 'POST /templates/t0/preview': ok({ subject: 'Good morning, Alex!', body: '<p>Hello Alex</p>' }) } });
    t.$('[data-tab=templates]').click();
    await t.waitFor(() => t.$$('#tab-templates .tpl').length === 3);
    expect(t.$$('#tab-templates .tpl strong').map((e) => e.textContent)).toEqual(['Good morning', 'Happy Friday', 'Have a great week']);
    t.$$('#tab-templates .tpl button')[0].click(); // Preview
    const frame = await t.waitFor(() => t.$('#modal-root iframe'));
    await t.waitFor(() => frame.srcdoc.includes('Hello Alex'));
    expect(frame.getAttribute('sandbox')).toBe(''); // no scripts, no same-origin
    expect(t.$('#modal-root .subject-line').textContent).toContain('Good morning, Alex!');
  });

  test('create posts the form', async () => {
    const t = boot({ storage: loggedIn, routes: { ...baseRoutes, 'GET /templates': ok([]), 'POST /templates': ok({ _id: 'n1' }) } });
    t.$('[data-tab=templates]').click();
    await t.waitFor(() => t.$('#tab-templates .card-head button'));
    t.$('#tab-templates .card-head button').click();
    const f = await t.waitFor(() => t.$('#modal-root form'));
    f.elements.name.value = 'Promo'; f.elements.subject.value = 'Sale {{name}}'; f.elements.body.value = 'Hi'; f.elements.type.value = 'custom';
    t.$$('#modal-root .modal-foot button')[1].click();
    await t.waitFor(() => t.calls.find((c) => c.method === 'POST' && c.path === '/templates'));
    expect(t.calls.find((c) => c.path === '/templates' && c.method === 'POST').body).toEqual({ name: 'Promo', subject: 'Sale {{name}}', body: 'Hi', type: 'custom' });
  });
});

describe('schedules tab', () => {
  const tpl = [{ _id: 't0', name: 'Good morning', type: 'greeting', subject: 's', body: 'b' }];
  const routes = (extra = {}) => ({ ...baseRoutes, 'GET /templates': ok(tpl), 'POST /schedules': ok({ _id: 's1' }), ...extra });
  const openTab = async (t) => { t.$('[data-tab=schedules]').click(); await t.waitFor(() => t.$('#tab-schedules form select[name=templateId]')); };
  const submit = (t) => t.$('#tab-schedules form').dispatchEvent(new t.w.Event('submit', { cancelable: true }));

  test('defaults to Asia/Kolkata and posts a daily schedule', async () => {
    const t = boot({ storage: loggedIn, routes: routes() });
    await openTab(t);
    expect(t.$('#tab-schedules select[name=timezone]').value).toBe('Asia/Kolkata');
    submit(t);
    await t.waitFor(() => t.calls.find((c) => c.method === 'POST' && c.path === '/schedules'));
    expect(t.calls.find((c) => c.method === 'POST' && c.path === '/schedules').body).toEqual({ templateId: 't0', type: 'daily', timezone: 'Asia/Kolkata', time: '09:00', recipientFilter: { type: 'all' } });
  });

  test('weekly: sends the checked days and a group filter', async () => {
    const t = boot({ storage: loggedIn, routes: routes() });
    await openTab(t);
    t.type(t.$('#tab-schedules select[name=type]'), 'weekly');
    const boxes = t.$$('#tab-schedules .checks input');
    boxes[1].checked = true; boxes[5].checked = true; // Mon, Fri
    t.type(t.$('#tab-schedules select[name=rtype]'), 'group');
    t.$('#tab-schedules input[name=group]').value = 'Sales';
    submit(t);
    await t.waitFor(() => t.calls.find((c) => c.method === 'POST' && c.path === '/schedules'));
    expect(t.calls.find((c) => c.method === 'POST' && c.path === '/schedules').body).toMatchObject({ type: 'weekly', daysOfWeek: [1, 5], recipientFilter: { type: 'group', group: 'Sales' } });
  });

  test('one-time: wall-clock time in the chosen zone is converted to UTC', async () => {
    const t = boot({ storage: loggedIn, routes: routes() });
    await openTab(t);
    t.type(t.$('#tab-schedules select[name=type]'), 'one-time');
    t.$('#tab-schedules input[name=sendAt]').value = '2027-01-15T09:00';
    submit(t);
    await t.waitFor(() => t.calls.find((c) => c.method === 'POST' && c.path === '/schedules'));
    expect(t.calls.find((c) => c.method === 'POST' && c.path === '/schedules').body.sendAt).toBe('2027-01-15T03:30:00.000Z'); // IST = UTC+5:30
    expect(t.calls.find((c) => c.path === '/schedules' && c.method === 'POST').body.time).toBeUndefined();
  });

  test('one-time in America/New_York respects DST (EDT in July, EST in January)', async () => {
    const t = boot({ storage: loggedIn, routes: routes() });
    await openTab(t);
    t.type(t.$('#tab-schedules select[name=type]'), 'one-time');
    t.type(t.$('#tab-schedules select[name=timezone]'), 'America/New_York');
    t.$('#tab-schedules input[name=sendAt]').value = '2027-07-01T09:00';
    submit(t);
    await t.waitFor(() => t.calls.filter((c) => c.method === 'POST' && c.path === '/schedules').length === 1);
    t.$('#tab-schedules input[name=sendAt]').value = '2027-01-15T09:00';
    submit(t);
    await t.waitFor(() => t.calls.filter((c) => c.method === 'POST' && c.path === '/schedules').length === 2);
    const bodies = t.calls.filter((c) => c.method === 'POST' && c.path === '/schedules').map((c) => c.body.sendAt);
    expect(bodies).toEqual(['2027-07-01T13:00:00.000Z', '2027-01-15T14:00:00.000Z']);
  });

  test('lists schedules with stats, Pause/Resume and Send now', async () => {
    const s = { _id: 's1', templateName: 'Good morning', type: 'daily', time: '09:00', timezone: 'Asia/Kolkata', isActive: true, recipientFilter: { type: 'all' }, nextRunAt: '2027-01-01T03:30:00.000Z', lastRunAt: null };
    const t = boot({ storage: loggedIn, routes: routes({
      'GET /schedules': ok([s]),
      'GET /schedules/s1/stats': ok({ runDate: 'x', sent: 7, failed: 2, pending: 1, total: 10 }),
      'PATCH /schedules/s1': ok({}),
      'POST /schedules/s1/send-now': ok({ enqueued: 10, skipped: 0 }),
    }) });
    await openTab(t);
    const row = await t.waitFor(() => t.$('#tab-schedules tbody tr'));
    await t.waitFor(() => row.textContent.includes('7 sent'));
    expect(row.textContent).toMatch(/2 failed/);
    expect(row.textContent).toMatch(/1 pending/);
    const [pause, send] = t.$$('#tab-schedules tbody button');
    expect(pause.textContent).toBe('Pause');
    pause.click();
    await t.waitFor(() => t.calls.find((c) => c.method === 'PATCH'));
    expect(t.calls.find((c) => c.method === 'PATCH').body).toEqual({ isActive: false });
    send.click();
    await t.waitFor(() => t.calls.find((c) => c.path === '/schedules/s1/send-now'));
  });
});

describe('logs tab', () => {
  test("shows today's sent/failed/pending counts and applies filters", async () => {
    const logs = (call) => ok({ items: call.query.limit === '1' ? [] : [{ _id: 'l1', runDate: '2026-12-02T03:30:00.000Z', contactEmail: 'a@x.com', status: 'failed', attempts: 3, error: 'SMTP down' }], page: 1, limit: 15, total: { sent: 12, failed: 3, queued: 4 }[call.query.status] ?? 1, totalPages: 1 });
    const t = boot({ storage: loggedIn, routes: { ...baseRoutes, 'GET /logs': logs } });
    t.$('[data-tab=logs]').click();
    await t.waitFor(() => t.$$('#tab-logs .stats .stat').length === 3);
    expect(t.$$('#tab-logs .stats b').map((b) => b.textContent)).toEqual(['12', '3', '4']);
    const today = t.calls.find((c) => c.path === '/logs' && c.query.status === 'sent');
    expect(new Date(today.query.startDate) <= new Date()).toBe(true);
    expect(new Date(today.query.endDate) >= new Date()).toBe(true);
    await t.waitFor(() => t.$('#tab-logs tbody td.mono'));
    expect(t.$('#tab-logs tbody').textContent).toContain('SMTP down');

    const sel = t.$$('#tab-logs select')[1]; // status
    t.type(sel, 'failed');
    t.$$('#tab-logs button').find((b) => b.textContent === 'Apply filters').click();
    await t.waitFor(() => t.calls.some((c) => c.path === '/logs' && c.query.status === 'failed' && c.query.limit === '15'));
  });
});
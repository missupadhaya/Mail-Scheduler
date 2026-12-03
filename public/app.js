/* Scheduled Email System - single-page UI (vanilla JS, no build step).
 * Security note: all dynamic content is inserted with DOM APIs / textContent, never innerHTML,
 * and email previews render inside a script-less sandboxed iframe. */
(() => {
  'use strict';

  const LS = { access: 'ese_access', refresh: 'ese_refresh', user: 'ese_user' };
  const DEFAULT_TZ = 'Asia/Kolkata';
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  /* ---------- tiny DOM helpers ---------- */
  const $ = (sel, root = document) => root.querySelector(sel);

  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k in el && k !== 'list') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return el;
  }
  const clear = (el) => { el.replaceChildren(); return el; };
  const badge = (text, kind = '') => h('span', { class: `badge ${kind}` }, text);
  const statusBadge = (s) => badge(s, { sent: 'ok', failed: 'bad', queued: 'warn' }[s] || '');

  let toastTimer;
  function toast(message, kind = 'info') {
    const t = $('#toast');
    t.textContent = message;
    t.className = `toast show ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 4500);
  }

  function modal(title, body, actions = []) {
    const root = $('#modal-root');
    const close = () => clear(root);
    const dialog = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'modal-head' }, h('h2', {}, title), h('button', { class: 'close', type: 'button', 'aria-label': 'Close', onclick: close }, '\u00d7')),
      body,
      actions.length ? h('div', { class: 'modal-foot' }, actions) : null);
    const backdrop = h('div', { class: 'modal-backdrop', onclick: (e) => { if (e.target === backdrop) close(); } }, dialog);
    clear(root).append(backdrop);
    return { close, dialog };
  }

  /* ---------- API client with automatic token refresh ---------- */
  class ApiError extends Error {
    constructor(message, status, data) { super(message); this.status = status; this.data = data; }
  }

  const store = {
    get access() { return localStorage.getItem(LS.access); },
    get refresh() { return localStorage.getItem(LS.refresh); },
    get user() { try { return JSON.parse(localStorage.getItem(LS.user)); } catch { return null; } },
    save({ accessToken, refreshToken, user }) {
      if (accessToken) localStorage.setItem(LS.access, accessToken);
      if (refreshToken) localStorage.setItem(LS.refresh, refreshToken);
      if (user) localStorage.setItem(LS.user, JSON.stringify(user));
    },
    clear() { Object.values(LS).forEach((k) => localStorage.removeItem(k)); },
  };

  let refreshing = null; // share one refresh call between concurrent 401s
  function refreshAccessToken() {
    if (!refreshing) {
      refreshing = (async () => {
        const res = await fetch('/auth/refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: store.refresh }),
        });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json || !json.success) throw new Error('refresh failed');
        store.save({ accessToken: json.data.accessToken });
      })().finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  async function api(path, { method = 'GET', body, form, auth = true } = {}) {
    const send = () => {
      const headers = {};
      if (auth && store.access) headers.Authorization = `Bearer ${store.access}`;
      let payload;
      if (form) payload = form;
      else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
      return fetch(path, { method, headers, body: payload });
    };
    let res = await send();
    if (res.status === 401 && auth && store.refresh) {
      try {
        await refreshAccessToken();
        res = await send();
      } catch {
        logout(false);
        throw new ApiError('Your session expired. Please log in again.', 401);
      }
    }
    const json = await res.json().catch(() => null);
    if (!res.ok || !json || json.success === false) {
      throw new ApiError((json && json.message) || `Request failed (${res.status})`, res.status, json && json.data);
    }
    return json.data;
  }

  const errText = (err) => {
    const details = Array.isArray(err.data) ? `: ${err.data.join('; ')}` : '';
    return `${err.message}${details}`;
  };
  const fail = (err) => { console.error(err); toast(errText(err), 'error'); };
  const qs = (obj) => {
    const p = new URLSearchParams();
    Object.entries(obj).forEach(([k, v]) => { if (v !== '' && v !== null && v !== undefined) p.set(k, v); });
    const s = p.toString();
    return s ? `?${s}` : '';
  };

  /* ---------- formatting & time zones ---------- */
  const fmtDateTime = (iso, tz) => {
    if (!iso) return '\u2014';
    try {
      return new Date(iso).toLocaleString('en-IN', { timeZone: tz || undefined, dateStyle: 'medium', timeStyle: 'short', timeZoneName: tz ? 'short' : undefined });
    } catch { return new Date(iso).toLocaleString(); }
  };

  function timeZones() {
    let list = [];
    try { list = Intl.supportedValuesOf('timeZone'); } catch { list = ['UTC', 'Asia/Kolkata', 'America/New_York', 'Europe/London']; }
    const set = new Set(list);
    set.add(DEFAULT_TZ); // some engines only list the legacy alias Asia/Calcutta
    set.add('UTC');
    return [...set].sort();
  }

  // Offset (ms) of `tz` from UTC at instant `ts`.
  function tzOffsetMs(ts, tz) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(ts));
    const o = {};
    parts.forEach((p) => { o[p.type] = p.value; });
    return Date.UTC(o.year, o.month - 1, o.day, o.hour, o.minute, o.second) - Math.floor(ts / 1000) * 1000;
  }

  // Interprets 'YYYY-MM-DDTHH:mm' as wall-clock time in `tz` and returns the matching UTC Date.
  function zonedToUtc(local, tz) {
    const [d, t] = local.split('T');
    const [y, m, day] = d.split('-').map(Number);
    const [hh, mm] = t.split(':').map(Number);
    const guess = Date.UTC(y, m - 1, day, hh, mm);
    let utc = guess - tzOffsetMs(guess, tz);
    utc = guess - tzOffsetMs(utc, tz); // refine across DST boundaries
    return new Date(utc);
  }

  /* ---------- shared widgets ---------- */
  function pager(state, total, totalPages, onChange) {
    return h('div', { class: 'pager' },
      h('span', { class: 'muted' }, `${total} total \u00b7 page ${state.page} of ${Math.max(totalPages, 1)}`),
      h('button', { class: 'btn small', type: 'button', disabled: state.page <= 1, onclick: () => { state.page -= 1; onChange(); } }, '\u2039 Prev'),
      h('button', { class: 'btn small', type: 'button', disabled: state.page >= totalPages, onclick: () => { state.page += 1; onChange(); } }, 'Next \u203a'));
  }

  function table(headers, rows, emptyText) {
    return h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, headers.map((x) => h('th', {}, x)))),
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { class: 'empty', colSpan: headers.length }, emptyText)))));
  }

  const debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  /* ================= AUTH ================= */
  function showAuth() {
    $('#app-view').classList.add('hidden');
    $('#auth-view').classList.remove('hidden');
  }

  function showApp() {
    $('#auth-view').classList.add('hidden');
    $('#app-view').classList.remove('hidden');
    const u = store.user;
    $('#user-name').textContent = u ? `${u.name}${u.role === 'admin' ? ' (admin)' : ''}` : '';
    switchTab('contacts');
  }

  function logout(callApi = true) {
    if (callApi && store.access) api('/auth/logout', { method: 'POST' }).catch(() => {});
    store.clear();
    clear($('#modal-root'));
    showAuth();
  }

  async function doLogin(email, password) {
    const data = await api('/auth/login', { method: 'POST', body: { email, password }, auth: false });
    store.save(data);
    showApp();
  }

  function setupAuth() {
    const loginForm = $('#login-form');
    const signupForm = $('#signup-form');
    const toggle = (login) => {
      loginForm.classList.toggle('hidden', !login);
      signupForm.classList.toggle('hidden', login);
      $('#show-login').classList.toggle('active', login);
      $('#show-signup').classList.toggle('active', !login);
    };
    $('#show-login').addEventListener('click', () => toggle(true));
    $('#show-signup').addEventListener('click', () => toggle(false));

    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(loginForm);
      $('#login-error').textContent = '';
      try { await doLogin(f.get('email'), f.get('password')); loginForm.reset(); }
      catch (err) { $('#login-error').textContent = errText(err); }
    });

    signupForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(signupForm);
      $('#signup-error').textContent = '';
      try {
        await api('/auth/signup', { method: 'POST', body: { name: f.get('name'), email: f.get('email'), password: f.get('password') }, auth: false });
        await doLogin(f.get('email'), f.get('password'));
        signupForm.reset();
        toast('Account created. Your 3 default templates are ready.', 'ok');
      } catch (err) { $('#signup-error').textContent = errText(err); }
    });

    $('#logout-btn').addEventListener('click', () => logout(true));
    $('#tabs').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tab]');
      if (b) switchTab(b.dataset.tab);
    });
  }

  /* ================= TABS ================= */
  const tabs = {};
  function switchTab(name) {
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    document.querySelectorAll('main .tab').forEach((s) => s.classList.toggle('hidden', s.id !== `tab-${name}`));
    tabs[name]();
  }

  /* ================= CONTACTS ================= */
  const contactsState = { page: 1, limit: 10, search: '', group: '' };

  tabs.contacts = () => {
    const root = clear($('#tab-contacts'));
    const summary = h('div', {});
    const listBox = h('div', {});

    const fileInput = h('input', { type: 'file', accept: '.xlsx,.csv', class: 'hidden', onchange: () => { if (fileInput.files[0]) upload(fileInput.files[0]); fileInput.value = ''; } });
    const dz = h('div', { class: 'dropzone', tabIndex: 0, role: 'button', 'aria-label': 'Upload contacts file',
      onclick: () => fileInput.click(),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') fileInput.click(); },
      ondragover: (e) => { e.preventDefault(); dz.classList.add('over'); },
      ondragleave: () => dz.classList.remove('over'),
      ondrop: (e) => { e.preventDefault(); dz.classList.remove('over'); if (e.dataTransfer.files[0]) upload(e.dataTransfer.files[0]); },
    }, h('strong', {}, 'Drag & drop a .xlsx or .csv file here, or click to browse'),
    h('div', { class: 'muted' }, 'Columns: name, email (required), birthday (YYYY-MM-DD), group \u2022 max 5,000 rows \u2022 5 MB'));

    async function upload(file) {
      if (!/\.(xlsx|csv)$/i.test(file.name)) return toast('Only .xlsx or .csv files are allowed', 'error');
      const form = new FormData();
      form.append('file', file);
      clear(summary).append(h('p', { class: 'muted' }, `Uploading ${file.name}\u2026`));
      try {
        const r = await api('/contacts/upload', { method: 'POST', form });
        renderSummary(r, file.name);
        contactsState.page = 1;
        loadList();
      } catch (err) { clear(summary); fail(err); }
    }

    function renderSummary(r, name) {
      clear(summary).append(
        h('h3', {}, `Upload result \u2014 ${name}`),
        h('div', { class: 'stats' },
          h('div', { class: 'stat' }, h('b', {}, r.total), h('span', {}, 'total')),
          h('div', { class: 'stat ok' }, h('b', {}, r.inserted), h('span', {}, 'inserted')),
          h('div', { class: 'stat warn' }, h('b', {}, r.duplicates), h('span', {}, 'duplicates')),
          h('div', { class: 'stat bad' }, h('b', {}, r.invalid), h('span', {}, 'invalid'))),
        ...(r.errors.length
          ? [h('h3', {}, 'Rejected rows'),
            table(['Row', 'Email', 'Reason'], r.errors.map((e) => h('tr', {}, h('td', {}, e.row), h('td', { class: 'mono' }, e.email || '(blank)'), h('td', {}, e.reason))))]
          : [h('p', { class: 'muted' }, 'No invalid rows.')]));
    }

    async function loadList() {
      try {
        const d = await api(`/contacts${qs({ page: contactsState.page, limit: contactsState.limit, search: contactsState.search, group: contactsState.group })}`);
        if (d.page > d.totalPages && d.totalPages > 0) { contactsState.page = d.totalPages; return loadList(); }
        const rows = d.items.map((c) => h('tr', {},
          h('td', {}, c.name), h('td', { class: 'mono' }, c.email), h('td', {}, c.group || '\u2014'), h('td', {}, c.birthday || '\u2014'),
          h('td', {}, c.unsubscribed ? badge('unsubscribed', 'bad') : badge('subscribed', 'ok')),
          h('td', {}, h('div', { class: 'actions' },
            c.unsubscribed
              ? h('button', { class: 'btn small', type: 'button', onclick: () => patch(c._id, { unsubscribed: false }, 'Contact resubscribed') }, 'Resubscribe')
              : h('button', { class: 'btn small', type: 'button', onclick: () => patch(c._id, { unsubscribed: true }, 'Contact unsubscribed') }, 'Unsubscribe'),
            h('button', { class: 'btn small danger', type: 'button', onclick: () => remove(c) }, 'Delete')))));
        clear(listBox).append(table(['Name', 'Email', 'Group', 'Birthday', 'Status', ''], rows, 'No contacts found. Upload a file to get started.'),
          pager(contactsState, d.total, d.totalPages, loadList));
      } catch (err) { fail(err); }
    }

    async function patch(id, body, msg) {
      try { await api(`/contacts/${id}`, { method: 'PATCH', body }); toast(msg, 'ok'); loadList(); } catch (err) { fail(err); }
    }
    async function remove(c) {
      if (!confirm(`Delete ${c.email}?`)) return;
      try { await api(`/contacts/${c._id}`, { method: 'DELETE' }); toast('Contact deleted', 'ok'); loadList(); } catch (err) { fail(err); }
    }

    const onFilter = debounce(() => { contactsState.page = 1; loadList(); });
    root.append(
      h('div', { class: 'card' }, h('h2', {}, 'Import contacts'), dz, fileInput, summary),
      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('h2', {}, 'Your contacts')),
        h('div', { class: 'row tight' },
          h('label', {}, 'Search name or email', h('input', { type: 'search', value: contactsState.search, placeholder: 'e.g. priya', oninput: (e) => { contactsState.search = e.target.value.trim(); onFilter(); } })),
          h('label', {}, 'Group', h('input', { type: 'text', value: contactsState.group, placeholder: 'e.g. Sales', oninput: (e) => { contactsState.group = e.target.value.trim(); onFilter(); } }))),
        listBox));
    loadList();
  };

  /* ================= TEMPLATES ================= */
  tabs.templates = () => {
    const root = clear($('#tab-templates'));
    const box = h('div', {});

    async function load() {
      try {
        const items = await api('/templates');
        clear(box).append(items.length
          ? h('div', { class: 'grid' }, items.map(card))
          : h('p', { class: 'muted' }, 'No templates yet. Create one to get started.'));
      } catch (err) { fail(err); }
    }

    const card = (t) => h('div', { class: 'tpl' },
      h('div', { class: 'card-head', style: 'margin:0' }, h('strong', {}, t.name), badge(t.type, t.type === 'greeting' ? 'info' : '')),
      h('div', {}, h('span', { class: 'muted' }, 'Subject: '), t.subject),
      h('p', {}, t.body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 110)),
      h('div', { class: 'actions' },
        h('button', { class: 'btn small primary', type: 'button', onclick: () => preview(t) }, 'Preview'),
        h('button', { class: 'btn small', type: 'button', onclick: () => edit(t) }, 'Edit'),
        h('button', { class: 'btn small danger', type: 'button', onclick: () => remove(t) }, 'Delete')));

    function edit(t) {
      const f = h('form', {},
        h('label', {}, 'Name', h('input', { name: 'name', required: true, maxLength: 100, value: t ? t.name : '' })),
        h('label', {}, 'Subject', h('input', { name: 'subject', required: true, maxLength: 200, value: t ? t.subject : '' })),
        h('label', {}, 'Type', h('select', { name: 'type' }, h('option', { value: 'greeting' }, 'Greeting'), h('option', { value: 'custom' }, 'Custom'))),
        h('label', {}, 'Body (HTML or plain text)', h('textarea', { name: 'body', required: true, maxLength: 20000, value: t ? t.body : '' }),
          h('small', { class: 'muted' }, 'Placeholders: {{name}} {{email}} {{date}} {{group}}. Unknown ones are removed. An unsubscribe footer is added automatically.')),
        h('p', { class: 'form-error', id: 'tpl-error' }));
      f.elements.type.value = t ? t.type : 'greeting';
      const save = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
        if (!f.reportValidity()) return;
        const body = Object.fromEntries(new FormData(f));
        try {
          await api(t ? `/templates/${t._id}` : '/templates', { method: t ? 'PUT' : 'POST', body });
          m.close(); toast(t ? 'Template updated' : 'Template created', 'ok'); load();
        } catch (err) { $('#tpl-error').textContent = errText(err); }
      } }, t ? 'Save changes' : 'Create template');
      const m = modal(t ? 'Edit template' : 'New template', f, [h('button', { class: 'btn', type: 'button', onclick: () => m.close() }, 'Cancel'), save]);
    }

    async function remove(t) {
      if (!confirm(`Delete template "${t.name}"?`)) return;
      try { await api(`/templates/${t._id}`, { method: 'DELETE' }); toast('Template deleted', 'ok'); load(); } catch (err) { fail(err); }
    }

    function preview(t) {
      const sample = h('div', { class: 'row' },
        h('label', {}, 'Sample name', h('input', { name: 'name', placeholder: 'e.g. Priya' })),
        h('label', {}, 'Sample email', h('input', { name: 'email', placeholder: 'priya@example.com' })),
        h('label', {}, 'Sample group', h('input', { name: 'group', placeholder: 'Sales' })));
      const subject = h('div', { class: 'subject-line' });
      const frame = h('iframe', { class: 'preview', title: 'Email preview', sandbox: '' }); // no scripts, no same-origin
      async function render() {
        const body = {};
        sample.querySelectorAll('input').forEach((i) => { if (i.value.trim()) body[i.name] = i.value.trim(); });
        try {
          const r = await api(`/templates/${t._id}/preview`, { method: 'POST', body });
          subject.replaceChildren(h('span', { class: 'muted' }, 'Subject: '), h('strong', {}, r.subject));
          frame.srcdoc = r.body;
        } catch (err) { fail(err); }
      }
      modal(`Preview \u2014 ${t.name}`, h('div', {}, sample, h('button', { class: 'btn small', type: 'button', onclick: render }, 'Refresh preview'), h('div', { style: 'height:10px' }), subject, frame));
      render();
    }

    root.append(h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Message templates'), h('button', { class: 'btn primary', type: 'button', onclick: () => edit(null) }, '+ New template')),
      box));
    load();
  };

  /* ================= SCHEDULES ================= */
  const describeSchedule = (s) => {
    if (s.type === 'daily') return `Daily at ${s.time}`;
    if (s.type === 'weekly') return `Weekly ${s.daysOfWeek.slice().sort().map((d) => DAYS[d]).join(', ')} at ${s.time}`;
    return 'One time';
  };
  const describeRecipients = (rf) => {
    if (!rf || rf.type === 'all') return 'All contacts';
    if (rf.type === 'group') return `Group: ${rf.group}`;
    return `${(rf.contactIds || []).length} selected contact(s)`;
  };

  tabs.schedules = () => {
    const root = clear($('#tab-schedules'));
    const listBox = h('div', {});
    let templates = [];

    async function load() {
      try {
        const [items, tpls] = await Promise.all([api('/schedules'), api('/templates')]);
        templates = tpls;
        renderForm();
        const rows = items.map((s) => {
          const statsCell = h('td', {}, h('span', { class: 'muted' }, '\u2026'));
          loadStats(s, statsCell);
          return h('tr', {},
            h('td', {}, h('strong', {}, s.templateName || '(template deleted)'), h('div', { class: 'muted' }, describeSchedule(s)), h('small', { class: 'muted' }, s.timezone)),
            h('td', {}, describeRecipients(s.recipientFilter)),
            h('td', {}, s.isActive ? badge('active', 'ok') : badge('paused', 'warn')),
            h('td', {}, fmtDateTime(s.nextRunAt, s.timezone)),
            h('td', {}, fmtDateTime(s.lastRunAt, s.timezone)),
            statsCell,
            h('td', {}, h('div', { class: 'actions' },
              h('button', { class: 'btn small', type: 'button', onclick: () => toggle(s) }, s.isActive ? 'Pause' : 'Resume'),
              h('button', { class: 'btn small primary', type: 'button', onclick: () => sendNow(s) }, 'Send now'),
              h('button', { class: 'btn small danger', type: 'button', onclick: () => remove(s) }, 'Delete'))));
        });
        clear(listBox).append(table(['Schedule', 'Recipients', 'Status', 'Next run', 'Last run', 'Latest run stats', ''], rows, 'No schedules yet.'));
      } catch (err) { fail(err); }
    }

    async function loadStats(s, cell) {
      try {
        const st = await api(`/schedules/${s._id}/stats`);
        cell.replaceChildren(st.runDate
          ? h('div', {}, badge(`${st.sent} sent`, 'ok'), ' ', badge(`${st.failed} failed`, st.failed ? 'bad' : ''), ' ', badge(`${st.pending} pending`, st.pending ? 'warn' : ''), h('div', { class: 'muted' }, h('small', {}, `of ${st.total}`)))
          : h('span', { class: 'muted' }, 'No runs yet'));
      } catch { cell.replaceChildren(h('span', { class: 'muted' }, 'n/a')); }
    }

    async function toggle(s) {
      try { await api(`/schedules/${s._id}`, { method: 'PATCH', body: { isActive: !s.isActive } }); toast(s.isActive ? 'Schedule paused' : 'Schedule resumed', 'ok'); load(); } catch (err) { fail(err); }
    }
    async function sendNow(s) {
      if (!confirm(`Send "${s.templateName}" to ${describeRecipients(s.recipientFilter).toLowerCase()} right now?`)) return;
      try {
        const r = await api(`/schedules/${s._id}/send-now`, { method: 'POST' });
        toast(`Queued ${r.enqueued} email(s)${r.skipped ? `, ${r.skipped} skipped` : ''}`, 'ok');
        setTimeout(load, 1500);
      } catch (err) { fail(err); }
    }
    async function remove(s) {
      if (!confirm('Delete this schedule?')) return;
      try { await api(`/schedules/${s._id}`, { method: 'DELETE' }); toast('Schedule deleted', 'ok'); load(); } catch (err) { fail(err); }
    }

    const formBox = h('div', { class: 'card' });
    function renderForm() {
      const tz = h('select', { name: 'timezone' }, timeZones().map((z) => h('option', { value: z }, z)));
      tz.value = DEFAULT_TZ;
      const type = h('select', { name: 'type' }, h('option', { value: 'daily' }, 'Daily'), h('option', { value: 'weekly' }, 'Weekly'), h('option', { value: 'one-time' }, 'One-time'));
      const tpl = h('select', { name: 'templateId', required: true }, templates.map((t) => h('option', { value: t._id }, `${t.name} (${t.type})`)));
      const time = h('input', { name: 'time', type: 'time', value: '09:00', required: true });
      const sendAt = h('input', { name: 'sendAt', type: 'datetime-local' });
      const days = h('div', { class: 'checks' }, DAYS.map((d, i) => h('label', {}, h('input', { type: 'checkbox', value: i }), d)));
      const rtype = h('select', { name: 'rtype' }, h('option', { value: 'all' }, 'All contacts'), h('option', { value: 'group' }, 'A group'), h('option', { value: 'ids' }, 'Specific contacts'));
      const group = h('input', { name: 'group', placeholder: 'Group name, e.g. Sales' });
      const contactSearch = h('input', { type: 'search', placeholder: 'Search contacts to pick from\u2026' });
      const contactSel = h('select', { multiple: true, 'aria-label': 'Contacts' });
      const picked = new Map(); // id -> label, survives re-searching
      const err = h('p', { class: 'form-error' });

      const grpTime = h('div', {}, h('label', {}, 'Time of day', time));
      const grpDays = h('div', {}, h('label', {}, 'Days of week'), days);
      const grpOnce = h('div', {}, h('label', {}, 'Send at (in the selected time zone)', sendAt));
      const grpGroup = h('div', {}, h('label', {}, 'Group', group));
      const grpIds = h('div', {}, h('label', {}, 'Contacts (Ctrl/Cmd+click for multiple)', contactSearch, contactSel), h('small', { class: 'muted', id: 'picked-count' }));

      const sync = () => {
        grpTime.classList.toggle('hidden', type.value === 'one-time');
        grpDays.classList.toggle('hidden', type.value !== 'weekly');
        grpOnce.classList.toggle('hidden', type.value !== 'one-time');
        grpGroup.classList.toggle('hidden', rtype.value !== 'group');
        grpIds.classList.toggle('hidden', rtype.value !== 'ids');
        if (rtype.value === 'ids' && !contactSel.options.length) loadContacts();
      };
      async function loadContacts() {
        try {
          const d = await api(`/contacts${qs({ limit: 100, search: contactSearch.value.trim() })}`);
          clear(contactSel).append(...d.items.map((c) => {
            const label = `${c.name} <${c.email}>`;
            return h('option', { value: c._id, selected: picked.has(c._id) }, label);
          }));
          d.items.forEach((c) => contactSel.querySelector(`option[value="${c._id}"]`).dataset.label = `${c.name} <${c.email}>`);
        } catch (e) { fail(e); }
      }
      contactSel.addEventListener('change', () => {
        [...contactSel.options].forEach((o) => { if (o.selected) picked.set(o.value, o.dataset.label); else picked.delete(o.value); });
        $('#picked-count').textContent = `${picked.size} contact(s) selected`;
      });
      contactSearch.addEventListener('input', debounce(loadContacts));
      type.addEventListener('change', sync);
      rtype.addEventListener('change', sync);

      const form = h('form', { onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = '';
        try {
          const body = { templateId: tpl.value, type: type.value, timezone: tz.value };
          if (type.value !== 'one-time') body.time = time.value;
          if (type.value === 'weekly') body.daysOfWeek = [...days.querySelectorAll('input:checked')].map((i) => Number(i.value));
          if (type.value === 'one-time') {
            if (!sendAt.value) throw new Error('Pick a date and time to send at');
            body.sendAt = zonedToUtc(sendAt.value, tz.value).toISOString();
          }
          body.recipientFilter = rtype.value === 'group' ? { type: 'group', group: group.value.trim() }
            : rtype.value === 'ids' ? { type: 'ids', contactIds: [...picked.keys()] } : { type: 'all' };
          await api('/schedules', { method: 'POST', body });
          toast('Schedule created', 'ok');
          load();
        } catch (ex) { err.textContent = errText(ex); }
      } },
      h('div', { class: 'row' }, h('label', {}, 'Template', tpl), h('label', {}, 'Repeat', type), h('label', {}, 'Time zone', tz)),
      h('div', { class: 'row' }, grpTime, grpDays, grpOnce),
      h('div', { class: 'row' }, h('label', {}, 'Send to', rtype), grpGroup, grpIds),
      err,
      h('button', { class: 'btn primary', type: 'submit', disabled: !templates.length }, templates.length ? 'Create schedule' : 'Create a template first'));
      clear(formBox).append(h('h2', {}, 'New schedule'), form);
      sync();
    }

    root.append(formBox, h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Your schedules'), h('button', { class: 'btn small', type: 'button', onclick: load }, 'Refresh')), listBox));
    load();
  };

  /* ================= LOGS ================= */
  const logsState = { page: 1, limit: 15, scheduleId: '', status: '', startDate: '', endDate: '' };

  tabs.logs = () => {
    const root = clear($('#tab-logs'));
    const summary = h('div', { class: 'stats' });
    const listBox = h('div', {});
    const schedSel = h('select', {}, h('option', { value: '' }, 'All schedules'));
    const statusSel = h('select', {}, ['', 'queued', 'sent', 'failed'].map((s) => h('option', { value: s }, s || 'Any status')));
    const start = h('input', { type: 'date', value: logsState.startDate });
    const end = h('input', { type: 'date', value: logsState.endDate });

    async function loadSummary() {
      const from = new Date(); from.setHours(0, 0, 0, 0); // local "today"
      const to = new Date(from.getTime() + 86400000 - 1);
      const count = (status) => api(`/logs${qs({ status, startDate: from.toISOString(), endDate: to.toISOString(), limit: 1 })}`).then((d) => d.total);
      try {
        const [sent, failed, queued] = await Promise.all([count('sent'), count('failed'), count('queued')]);
        clear(summary).append(
          h('div', { class: 'stat ok' }, h('b', {}, sent), h('span', {}, 'sent today')),
          h('div', { class: 'stat bad' }, h('b', {}, failed), h('span', {}, 'failed today')),
          h('div', { class: 'stat warn' }, h('b', {}, queued), h('span', {}, 'pending today')));
      } catch (err) { fail(err); }
    }

    async function loadList() {
      try {
        const d = await api(`/logs${qs(logsState)}`);
        const rows = d.items.map((l) => h('tr', {},
          h('td', {}, fmtDateTime(l.runDate)),
          h('td', { class: 'mono' }, l.contactEmail || '(deleted contact)'),
          h('td', {}, statusBadge(l.status)),
          h('td', {}, l.attempts),
          h('td', {}, l.sentAt ? fmtDateTime(l.sentAt) : '\u2014'),
          h('td', { class: 'muted' }, l.error || '')));
        clear(listBox).append(table(['Run', 'Recipient', 'Status', 'Attempts', 'Sent at', 'Error'], rows, 'No log entries match these filters.'),
          pager(logsState, d.total, d.totalPages, loadList));
      } catch (err) { fail(err); }
    }

    api('/schedules').then((items) => items.forEach((s) => schedSel.append(h('option', { value: s._id }, `${s.templateName || 'schedule'} \u2014 ${describeSchedule(s)}`)))).catch(() => {});

    const apply = () => {
      Object.assign(logsState, { page: 1, scheduleId: schedSel.value, status: statusSel.value, startDate: start.value, endDate: end.value });
      loadList();
    };
    root.append(
      h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Today'), h('button', { class: 'btn small', type: 'button', onclick: () => { loadSummary(); loadList(); } }, 'Refresh')), summary),
      h('div', { class: 'card' }, h('h2', {}, 'Delivery log'),
        h('div', { class: 'row tight' }, h('label', {}, 'Schedule', schedSel), h('label', {}, 'Status', statusSel), h('label', {}, 'From', start), h('label', {}, 'To', end),
          h('div', {}, h('button', { class: 'btn primary', type: 'button', onclick: apply }, 'Apply filters'))),
        listBox));
    loadSummary();
    loadList();
  };

  /* ================= BOOT ================= */
  setupAuth();
  if (store.access && store.user) showApp(); else showAuth();
})();

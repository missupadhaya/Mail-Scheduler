process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test_access';
process.env.JWT_REFRESH_SECRET = 'test_refresh';
process.env.BASE_URL = 'http://localhost:3000';

jest.mock('../src/models/Template', () => {
  let seq = 0;
  const store = [];
  const m = (d, q) => Object.entries(q).every(([k, v]) => String(d[k]) === String(v));
  const chain = (arr) => { const o = { sort: () => o, lean: () => o, then: (r, j) => Promise.resolve(arr).then(r, j) }; return o; };
  return {
    __store: store,
    countDocuments: async (q) => store.filter((d) => m(d, q)).length,
    insertMany: async (docs) => { const out = docs.map((d) => ({ _id: `t${++seq}`, ...d })); store.push(...out); return out; },
    find: (q) => chain(store.filter((d) => m(d, q))),
    findOne: (q) => ({ lean: async () => store.find((d) => m(d, q)) || null }),
    create: async (d) => { const o = { _id: `t${++seq}`, ...d }; store.push(o); return { toObject: () => o }; },
    findOneAndUpdate: (q, ops) => ({ lean: async () => { const d = store.find((x) => m(x, q)); if (d) Object.assign(d, ops.$set); return d || null; } }),
    findOneAndDelete: (q) => ({ lean: async () => { const i = store.findIndex((x) => m(x, q)); return i < 0 ? null : store.splice(i, 1)[0]; } }),
  };
});
jest.mock('../src/models/Contact', () => {
  const store = [];
  return {
    __store: store,
    findOne: (q) => ({ lean: async () => store.find((d) => d.userId === q.userId) || null }),
    updateOne: async (q) => { const d = store.find((x) => x._id === q._id && x.userId === q.userId); if (d) d.unsubscribed = true; return { matchedCount: d ? 1 : 0 }; },
  };
});

const request = require('supertest');
const jwt = require('jsonwebtoken');
const Template = require('../src/models/Template');
const Contact = require('../src/models/Contact');
const app = require('../src/app');
const { renderTemplate, formatDate } = require('../src/utils/templateRenderer');
const { signUnsubscribeToken } = require('../src/utils/unsubscribeToken');
const { ensureDefaultTemplates } = require('../src/services/templateService');

const auth = (id, role = 'Editor') => ({
  Authorization: `Bearer ${jwt.sign({ role }, process.env.JWT_ACCESS_SECRET, { subject: id, expiresIn: '15m' })}`,
});
beforeEach(() => { Template.__store.length = 0; Contact.__store.length = 0; });

describe('templateRenderer', () => {
  const contact = { _id: 'c1', name: 'Asha', email: 'asha@x.com', group: 'Sales' };

  test('fills known placeholders, strips unknown, formats date', () => {
    const r = renderTemplate(
      { subject: 'Hi {{ name }} [{{unknown}}]', body: '<p>{{name}} {{EMAIL}} {{group}} {{date}} {{ nope.x }} {{}}</p>' },
      contact, { userId: 'u1', date: new Date('2026-12-02T10:00:00Z') });
    expect(r.subject).toBe('Hi Asha []');
    expect(r.html).toContain('<p>Asha asha@x.com Sales December 2, 2026  </p>');
    expect(r.html + r.text + r.subject).not.toMatch(/\{\{|\}\}/);
    expect(formatDate(new Date('2026-12-02T10:00:00Z'))).toBe('December 2, 2026');
  });

  test('escapes recipient values in HTML but not in text; no double substitution', () => {
    const evil = { _id: 'c1', name: '<script>alert(1)</script>', email: '{{group}}', group: 'A&B' };
    const r = renderTemplate({ subject: 's {{name}}', body: '<p>{{name}} {{email}} {{group}}</p>' }, evil, { userId: 'u1' });
    expect(r.html).not.toContain('<script>');
    expect(r.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; {{group}} A&amp;B');
    expect(r.text).toContain('<script>alert(1)</script> {{group}} A&B');
  });

  test('plain-text body is escaped + newline->br; subject newlines stripped; default name', () => {
    const r = renderTemplate({ subject: 'a\r\nBcc: x', body: 'Hi {{name}}\n1 < 2 & 3 > 2' }, { _id: 'c1' }, { userId: 'u1' });
    expect(r.subject).toBe('a Bcc: x');
    expect(r.html).toContain('Hi there<br>\n1 &lt; 2 &amp; 3 &gt; 2');
  });

  test('footer with signed unsubscribe link in html and text', () => {
    const r = renderTemplate({ subject: 's', body: '<p>x</p>' }, contact, { userId: 'u1' });
    const token = /unsubscribe\/([\w-]+\.[\w-]+\.[\w-]+)/.exec(r.text)[1];
    expect(r.html).toContain(`href="http://localhost:3000/unsubscribe/${token}"`);
    expect(r.text).toContain(`http://localhost:3000/unsubscribe/${token}`);
    const p = jwt.decode(token);
    expect(p).toMatchObject({ contactId: 'c1', userId: 'u1' });
    expect(() => jwt.verify(token, process.env.JWT_ACCESS_SECRET)).toThrow(); // not an access token
  });
});

describe('default templates', () => {
  test('seeds 3 once, not again if user already has templates', async () => {
    expect(await ensureDefaultTemplates('u1')).toBe(true);
    expect(Template.__store.map((t) => t.name)).toEqual(['Good morning', 'Happy Friday', 'Have a great week']);
    expect(await ensureDefaultTemplates('u1')).toBe(false);
    expect(Template.__store).toHaveLength(3);
  });
});

describe('/templates', () => {
  test('requires auth and enforces role permissions', async () => {
    expect((await request(app).get('/templates')).status).toBe(401);

    const { body: { data: created } } = await request(app)
      .post('/templates')
      .set(auth('u1', 'Editor'))
      .send({ name: 'T1', subject: 'Hi {{name}}', body: '<p>Hello</p>', type: 'custom' });

    expect((await request(app).get('/templates').set(auth('u1', 'Viewer'))).status).toBe(200);
    expect((await request(app).post(`/templates/${created._id}/preview`).set(auth('u1', 'Viewer')).send()).status).toBe(200);
    expect((await request(app).post('/templates').set(auth('u1', 'Viewer')).send({ name: 'X', subject: 'S', body: 'B', type: 'custom' })).status).toBe(403);
    expect((await request(app).put(`/templates/${created._id}`).set(auth('u1', 'Viewer')).send({ name: 'X' })).status).toBe(403);
    expect((await request(app).delete(`/templates/${created._id}`).set(auth('u1', 'Viewer'))).status).toBe(403);
  });

  test('CRUD is scoped to the owner and validated', async () => {
    const bad = await request(app).post('/templates').set(auth('u1')).send({ name: 'x', subject: 's', body: 'b', type: 'weird' });
    expect(bad.status).toBe(400);
    const ok = await request(app).post('/templates').set(auth('u1')).send({ name: 'Mine', subject: 'S', body: 'B', type: 'custom', userId: 'u2' });
    expect(ok.status).toBe(201);
    expect(ok.body.data.userId).toBe('u1');
    const id = ok.body.data._id;

    expect((await request(app).get('/templates').set(auth('u2'))).body.data).toHaveLength(0);
    expect((await request(app).get('/templates').set(auth('u1'))).body.data).toHaveLength(1);
    expect((await request(app).put(`/templates/${id}`).set(auth('u2')).send({ name: 'Hack' })).status).toBe(404);
    expect((await request(app).put(`/templates/${id}`).set(auth('u1')).send({})).status).toBe(400);
    const up = await request(app).put(`/templates/${id}`).set(auth('u1')).send({ subject: 'New' });
    expect(up.body.data.subject).toBe('New');
    expect((await request(app).delete(`/templates/${id}`).set(auth('u2'))).status).toBe(404);
    expect((await request(app).delete(`/templates/${id}`).set(auth('u1'))).status).toBe(200);
  });

  test('preview: sample body, DB contact, or built-in sample', async () => {
    const { body: { data: t } } = await request(app).post('/templates').set(auth('u1')).send({ name: 'T', subject: 'Hi {{name}}', body: '<p>{{name}} / {{group}}</p>', type: 'custom' });
    let r = await request(app).post(`/templates/${t._id}/preview`).set(auth('u1')).send({ name: 'Zed', group: 'Eng' });
    expect(r.body.data.subject).toBe('Hi Zed');
    expect(r.body.data.body).toContain('<p>Zed / Eng</p>');
    expect(r.body.data.body).toContain('/unsubscribe/');
    Contact.__store.push({ _id: 'c9', userId: 'u1', name: 'FromDb', email: 'd@x.com' });
    r = await request(app).post(`/templates/${t._id}/preview`).set(auth('u1')).send();
    expect(r.body.data.subject).toBe('Hi FromDb');
    Contact.__store.length = 0;
    r = await request(app).post(`/templates/${t._id}/preview`).set(auth('u1')).send();
    expect(r.body.data.subject).toBe('Hi Alex');
    expect((await request(app).post(`/templates/${t._id}/preview`).set(auth('u2')).send()).status).toBe(404);
  });
});

describe('GET /unsubscribe/:token (public)', () => {
  test('valid token unsubscribes and shows confirmation', async () => {
    Contact.__store.push({ _id: 'c1', userId: 'u1', unsubscribed: false });
    const r = await request(app).get(`/unsubscribe/${signUnsubscribeToken({ contactId: 'c1', userId: 'u1' })}`);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/html/);
    expect(r.text).toContain('You have been unsubscribed from future emails.');
    expect(Contact.__store[0].unsubscribed).toBe(true);
  });
  test('invalid / forged / access tokens are rejected; unknown contact 404', async () => {
    expect((await request(app).get('/unsubscribe/garbage')).status).toBe(400);
    const forged = jwt.sign({ contactId: 'c1', userId: 'u1', purpose: 'unsubscribe' }, 'wrong');
    expect((await request(app).get(`/unsubscribe/${forged}`)).status).toBe(400);
    const access = jwt.sign({ role: 'Admin' }, process.env.JWT_ACCESS_SECRET, { subject: 'u1' });
    expect((await request(app).get(`/unsubscribe/${access}`)).status).toBe(400);
    expect((await request(app).get(`/unsubscribe/${signUnsubscribeToken({ contactId: 'zzz', userId: 'u1' })}`)).status).toBe(404);
  });
});
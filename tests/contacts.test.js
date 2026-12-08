process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test_access';
process.env.JWT_REFRESH_SECRET = 'test_refresh';

// Minimal in-memory fake of the Contact model.
jest.mock('../src/models/Contact', () => {
  let seq = 0;
  const store = [];
  const match = (d, q) =>
    Object.entries(q).every(([k, v]) => {
      if (k === '$or') return v.some((sub) => match(d, sub));
      if (v instanceof RegExp) return v.test(d[k] || '');
      if (v && v.$in) return v.$in.includes(d[k]);
      return String(d[k]) === String(v);
    });
  const chain = (arr) => {
    const o = {
      select: () => o, sort: () => o, lean: () => o,
      skip: (n) => { arr = arr.slice(n); return o; },
      limit: (n) => { arr = arr.slice(0, n); return o; },
      then: (res, rej) => Promise.resolve(arr).then(res, rej),
    };
    return o;
  };
  return {
    __store: store,
    find: (q) => chain(store.filter((d) => match(d, q))),
    countDocuments: async (q) => store.filter((d) => match(d, q)).length,
    insertMany: jest.fn(async (docs) => {
      const out = docs.map((d) => ({ _id: `c${++seq}`, unsubscribed: false, ...d }));
      store.push(...out);
      return out;
    }),
    findOneAndUpdate: (q, ops) => ({
      lean: async () => {
        const d = store.find((x) => match(x, q));
        if (!d) return null;
        Object.assign(d, ops.$set || {});
        Object.keys(ops.$unset || {}).forEach((k) => delete d[k]);
        return d;
      },
    }),
    findOneAndDelete: (q) => ({
      lean: async () => {
        const i = store.findIndex((x) => match(x, q));
        return i === -1 ? null : store.splice(i, 1)[0];
      },
    }),
  };
});

const path = require('path');
const fs = require('fs');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const XLSX = require('xlsx');
const Contact = require('../src/models/Contact');
const app = require('../src/app');
const svc = require('../src/services/contactService');

const tok = (id, role = 'Editor') => jwt.sign({ role }, process.env.JWT_ACCESS_SECRET, { subject: id, expiresIn: '15m' });
const auth = (id, role = 'Editor') => ({ Authorization: `Bearer ${tok(id, role)}` });
const csv = (text) => Buffer.from(text, 'utf8');

beforeEach(() => { Contact.__store.length = 0; Contact.insertMany.mockClear(); });

describe('parsing & validation', () => {
  test('case-insensitive headers, defaults, excel row numbers, errors', () => {
    const rows = svc.parseBuffer(csv('EMAIL,Name,GROUP,Birthday\nA@x.com, ,Sales,1990-05-17\nbad,Bob,,\n,Cy,,\nd@x.com,D,,1990-02-31\n'));
    expect(rows.map((r) => r.row)).toEqual([2, 3, 4, 5]);
    const { valid, errors } = svc.validateRows(rows);
    expect(valid).toEqual([{ email: 'a@x.com', name: 'there', birthday: '1990-05-17', group: 'Sales' }]);
    expect(errors.map((e) => [e.row, e.email])).toEqual([[3, 'bad'], [4, ''], [5, 'd@x.com']]);
  });

  test('CSV date text is not auto-converted (12/05/1990 and 1990-02-31 stay invalid)', () => {
    const { valid, errors } = svc.validateRows(svc.parseBuffer(csv('email,birthday\na@x.com,12/05/1990\nb@x.com,1990-02-31\nc@x.com,1990-05-17\n')));
    expect(valid.map((v) => v.email)).toEqual(['c@x.com']);
    expect(errors).toHaveLength(2);
  });

  test('excel serial dates convert', () => {
    expect(svc.normalizeBirthday(33010)).toEqual({ value: '1990-05-17' });
  });

  test('missing email column / over 5000 rows -> 400-type AppError', () => {
    expect(() => svc.parseBuffer(csv('name\nx\n'))).toThrow(/email/);
    const big = 'email\n' + Array.from({ length: 5001 }, (_, i) => `u${i}@x.com`).join('\n');
    expect(() => svc.parseBuffer(csv(big))).toThrow(/Too many rows/);
    const ok = 'email\n' + Array.from({ length: 5000 }, (_, i) => `u${i}@x.com`).join('\n');
    expect(svc.parseBuffer(csv(ok))).toHaveLength(5000);
  });
});

describe('POST /contacts/upload', () => {
  const up = (buf, name, id = 'u1', role = 'Editor') =>
    request(app).post('/contacts/upload').set(auth(id, role)).attach('file', buf, name);

  test('requires auth and enforces role permissions', async () => {
    expect((await request(app).post('/contacts/upload')).status).toBe(401);
    expect((await up(csv('email\na@x.com\n'), 'a.csv', 'u1', 'Viewer')).status).toBe(403);
  });

  test('rejects bad type, oversize, and missing file with 400', async () => {
    expect((await up(Buffer.from('x'), 'a.txt')).status).toBe(400);
    expect((await up(Buffer.alloc(5 * 1024 * 1024 + 10, 'a'), 'big.csv')).status).toBe(400);
    expect((await request(app).post('/contacts/upload').set(auth('u1'))).status).toBe(400);
  });

  test('sample file: summary, batching, and re-upload is all duplicates', async () => {
    const buf = fs.readFileSync(path.join(__dirname, '..', 'samples', 'sample_contacts.xlsx'));
    const r = await up(buf, 'sample_contacts.xlsx');
    expect(r.status).toBe(200);
    const d = r.body.data;
    expect(d).toMatchObject({ total: 320, inserted: 280, duplicates: 25, invalid: 15 });
    expect(d.errors).toHaveLength(15);
    expect(d.errors[0]).toEqual({ row: expect.any(Number), email: expect.any(String), reason: expect.any(String) });
    expect(Contact.insertMany.mock.calls.map((c) => c[0].length)).toEqual([280]);
    expect(Contact.insertMany.mock.calls[0][1]).toEqual({ ordered: false });
    expect(Contact.__store.filter((c) => c.name === 'there').length).toBeGreaterThan(0);
    expect(Contact.__store.every((c) => c.birthday === undefined || /^\d{4}-\d{2}-\d{2}$/.test(c.birthday))).toBe(true);

    const again = await up(buf, 'sample_contacts.xlsx');
    expect(again.body.data).toMatchObject({ total: 320, inserted: 0, duplicates: 305, invalid: 15 });
    // another user is independent
    const other = await up(buf, 'sample_contacts.xlsx', 'u2');
    expect(other.body.data.inserted).toBe(280);
  });

  test('inserts in batches of 500', async () => {
    const text = 'email\n' + Array.from({ length: 1200 }, (_, i) => `u${i}@x.com`).join('\n');
    const r = await up(csv(text), 'many.csv');
    expect(r.body.data.inserted).toBe(1200);
    expect(Contact.insertMany.mock.calls.map((c) => c[0].length)).toEqual([500, 500, 200]);
  });

  test('xlsx built on the fly with real date cells', async () => {
    const ws = XLSX.utils.aoa_to_sheet([['name', 'email', 'birthday'], ['A', 'a@x.com', '']]);
    ws.C2 = { t: 'n', v: 33010, z: 'yyyy-mm-dd' };
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'S');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const r = await up(buf, 'd.xlsx');
    expect(r.body.data.inserted).toBe(1);
    expect(Contact.__store[0].birthday).toBe('1990-05-17');
  });
});

describe('CRUD', () => {
  beforeEach(async () => {
    await Contact.insertMany([
      { userId: 'u1', email: 'alice@x.com', name: 'Alice', group: 'Sales' },
      { userId: 'u1', email: 'bob@x.com', name: 'Bob', group: 'Marketing' },
      { userId: 'u2', email: 'alice2@x.com', name: 'Alice Other', group: 'Sales' },
    ]);
  });

  test('Viewer has read-only access to contacts', async () => {
    const [mine] = Contact.__store;
    const read = await request(app).get('/contacts').set(auth('u1', 'Viewer'));
    expect(read.status).toBe(200);
    expect((await request(app).patch(`/contacts/${mine._id}`).set(auth('u1', 'Viewer')).send({ group: 'Eng' })).status).toBe(403);
    expect((await request(app).delete(`/contacts/${mine._id}`).set(auth('u1', 'Viewer'))).status).toBe(403);
  });

  test('list is scoped, searchable, filterable, paginated', async () => {
    let r = await request(app).get('/contacts').set(auth('u1'));
    expect(r.body.data).toMatchObject({ total: 2, page: 1, limit: 20, totalPages: 1 });
    r = await request(app).get('/contacts?search=ALI').set(auth('u1'));
    expect(r.body.data.items.map((c) => c.email)).toEqual(['alice@x.com']);
    r = await request(app).get('/contacts?group=Marketing').set(auth('u1'));
    expect(r.body.data.total).toBe(1);
    r = await request(app).get('/contacts?limit=1&page=2').set(auth('u1'));
    expect(r.body.data.items).toHaveLength(1);
    expect(r.body.data.totalPages).toBe(2);
    expect((await request(app).get('/contacts?limit=1000').set(auth('u1'))).status).toBe(400);
    expect((await request(app).get('/contacts?search=.*').set(auth('u1'))).body.data.total).toBe(0); // regex escaped
  });

  test('patch: owned only, validated, whitelisted fields', async () => {
    const [mine] = Contact.__store;
    const other = Contact.__store[2];
    let r = await request(app).patch(`/contacts/${mine._id}`).set(auth('u1')).send({ unsubscribed: true, group: 'Eng', email: 'hack@x.com' });
    expect(r.status).toBe(200);
    expect(mine).toMatchObject({ unsubscribed: true, group: 'Eng', email: 'alice@x.com' });
    expect((await request(app).patch(`/contacts/${mine._id}`).set(auth('u1')).send({ birthday: '1990-02-31' })).status).toBe(400);
    expect((await request(app).patch(`/contacts/${mine._id}`).set(auth('u1')).send({})).status).toBe(400);
    expect((await request(app).patch(`/contacts/${mine._id}`).set(auth('u1')).send({ unsubscribed: 'maybe' })).status).toBe(400);
    expect((await request(app).patch(`/contacts/${other._id}`).set(auth('u1')).send({ name: 'X' })).status).toBe(404);
    r = await request(app).patch(`/contacts/${mine._id}`).set(auth('u1')).send({ group: '' });
    expect(mine.group).toBeUndefined();
  });

  test('delete: owned only', async () => {
    const other = Contact.__store[2];
    expect((await request(app).delete(`/contacts/${other._id}`).set(auth('u1'))).status).toBe(404);
    const mine = Contact.__store[0];
    expect((await request(app).delete(`/contacts/${mine._id}`).set(auth('u1'))).status).toBe(200);
    expect(Contact.__store).toHaveLength(2);
  });
});
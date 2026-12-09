process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test_access';
process.env.JWT_REFRESH_SECRET = 'test_refresh';

jest.mock('../src/services/templateService', () => ({ ensureDefaultTemplates: jest.fn(async () => true) }));

// In-memory fake of the User model (only the methods authService uses).
jest.mock('../src/models/User', () => {
  let seq = 0;
  const store = [];
  const make = (d) => {
    const doc = { _id: `u${++seq}`, role: 'Viewer', createdAt: new Date(), ...d };
    doc.save = async () => doc;
    return doc;
  };
  return {
    __store: store,
    findOne: async (q) => store.find((u) => u.email === q.email) || null,
    findById: async (id) => store.find((u) => u._id === id) || null,
    findByIdAndUpdate: async (id, upd) => {
      const u = store.find((x) => x._id === id);
      if (!u) return null;
      Object.assign(u, upd.$set || upd);
      return u;
    },
    create: async (d) => { const u = make(d); store.push(u); return u; },
    updateOne: async (q, upd) => { const u = store.find((x) => x._id === q._id); if (u && upd.$unset) delete u.refreshToken; },
    find: () => ({ select: () => ({ sort: () => ({ lean: async () => store.slice() }) }) }),
  };
});

const request = require('supertest');
const jwt = require('jsonwebtoken');
const User = require('../src/models/User');
const app = require('../src/app');

const creds = { name: 'Asha', email: 'Asha@Example.com', password: 'Passw0rdX' };

describe('auth', () => {
  test('signup validates password rules', async () => {
    for (const password of ['short1', 'allletters', '12345678']) {
      const r = await request(app).post('/auth/signup').send({ ...creds, password });
      expect(r.status).toBe(400);
    }
    expect((await request(app).post('/auth/signup').send({ ...creds, email: 'bad' })).status).toBe(400);
  });

  test('signup 201 without passwordHash, then 409 on duplicate', async () => {
    const r = await request(app).post('/auth/signup').send(creds);
    expect(r.status).toBe(201);
    expect(r.body.data.email).toBe('asha@example.com');
    expect(JSON.stringify(r.body)).not.toMatch(/passwordHash|Passw0rdX/);
    expect(User.__store[0].passwordHash).not.toBe(creds.password);
    expect((await request(app).post('/auth/signup').send(creds)).status).toBe(409);
  });

  test('login, refresh, logout flow', async () => {
    const bad = await request(app).post('/auth/login').send({ email: creds.email, password: 'wrongpass1' });
    expect(bad.status).toBe(401);

    const ok = await request(app).post('/auth/login').send({ email: creds.email, password: creds.password });
    expect(ok.status).toBe(200);
    const { accessToken, refreshToken } = ok.body.data;
    const a = jwt.decode(accessToken);
    expect(a.exp - a.iat).toBe(15 * 60);
    const r = jwt.decode(refreshToken);
    expect(r.exp - r.iat).toBe(7 * 24 * 3600);
    expect(User.__store[0].refreshToken).not.toBe(refreshToken); // stored hashed

    const ref = await request(app).post('/auth/refresh').send({ refreshToken });
    expect(ref.status).toBe(200);
    expect(ref.body.data.accessToken).toBeTruthy();
    expect((await request(app).post('/auth/refresh').send({ refreshToken: 'junk' })).status).toBe(401);
    expect((await request(app).post('/auth/refresh').send({ refreshToken: accessToken })).status).toBe(401);

    expect((await request(app).post('/auth/logout')).status).toBe(401);
    expect((await request(app).post('/auth/logout').set('Authorization', `Bearer ${accessToken}`)).status).toBe(200);
    expect((await request(app).post('/auth/refresh').send({ refreshToken })).status).toBe(401);
  });

  test('GET /auth/users: 401 / 403 / 200 for Admin', async () => {
    expect((await request(app).get('/auth/users')).status).toBe(401);
    const login = await request(app).post('/auth/login').send({ email: creds.email, password: creds.password });
    const viewerTok = login.body.data.accessToken;
    expect((await request(app).get('/auth/users').set('Authorization', `Bearer ${viewerTok}`)).status).toBe(403);

    const adminTok = jwt.sign({ role: 'Admin' }, process.env.JWT_ACCESS_SECRET, { subject: 'admin1', expiresIn: '15m' });
    const r = await request(app).get('/auth/users').set('Authorization', `Bearer ${adminTok}`);
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toMatch(/passwordHash/);
  });

  test('PATCH /auth/users/:id/role enforces Admin role and valid enum', async () => {
    const targetId = User.__store[0]._id;
    const editorTok = jwt.sign({ role: 'Editor' }, process.env.JWT_ACCESS_SECRET, { subject: 'ed1', expiresIn: '15m' });
    const adminTok = jwt.sign({ role: 'Admin' }, process.env.JWT_ACCESS_SECRET, { subject: 'admin1', expiresIn: '15m' });

    const forbidden = await request(app)
      .patch(`/auth/users/${targetId}/role`)
      .set('Authorization', `Bearer ${editorTok}`)
      .send({ role: 'Editor' });
    expect(forbidden.status).toBe(403);

    const invalid = await request(app)
      .patch(`/auth/users/${targetId}/role`)
      .set('Authorization', `Bearer ${adminTok}`)
      .send({ role: 'superuser' });
    expect(invalid.status).toBe(400);

    const ok = await request(app)
      .patch(`/auth/users/${targetId}/role`)
      .set('Authorization', `Bearer ${adminTok}`)
      .send({ role: 'Editor' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.role).toBe('Editor');
  });

  test('login is rate limited to 5/min per IP', async () => {
    let last;
    for (let i = 0; i < 6; i++) last = await request(app).post('/auth/login').send({ email: creds.email, password: 'wrongpass1' });
    expect(last.status).toBe(429);
  });
});
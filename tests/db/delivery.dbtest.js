process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test_access';
process.env.JWT_REFRESH_SECRET = 'test_refresh';
process.env.BASE_URL = 'http://localhost:3000';

const { describe, test, before, after, beforeEach, afterEach, mock } = require('node:test');
const { expect } = require('expect');
const mongoose = require('mongoose');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const db = require('../helpers/mongo');
const Schedule = require('../../src/models/Schedule');
const Template = require('../../src/models/Template');
const Contact = require('../../src/models/Contact');
const EmailLog = require('../../src/models/EmailLog');
const Job = require('../../src/models/Job');
const app = require('../../src/app');
const mailer = require('../../src/config/mailer');
const worker = require('../../src/jobs/worker');

const oid = () => new mongoose.Types.ObjectId();
const tok = (id, role = 'Editor') => ({
  Authorization: `Bearer ${jwt.sign({ role }, process.env.JWT_ACCESS_SECRET, { subject: String(id), expiresIn: '15m' })}`,
});
const noPause = async () => {};

describe('delivery', () => {
  let userA;
  let userB;
  let template;
  let schedA;

  before(db.connect);
  after(db.disconnect);
  afterEach(() => mock.restoreAll());
  beforeEach(async () => {
    await db.clear();
    userA = oid();
    userB = oid();
    template = await Template.create({ userId: userA, name: 'T', subject: 'Hi {{name}}', body: '<p>Hello {{name}}</p>', type: 'custom' });
    schedA = await Schedule.create({ userId: userA, templateId: template._id, type: 'daily', time: '09:00', nextRunAt: new Date(Date.now() + 3600e3) });
  });

  // Creates n contacts, each with a queued EmailLog + pending Job for one run.
  const seed = async (n, { schedule = schedA, runDate = '2026-12-02T03:30:00.000Z', job = {}, log = {}, contact = {} } = {}) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      const c = await Contact.create({ userId: schedule.userId, email: `${oid()}@x.com`, name: `N${i}`, ...contact });
      await EmailLog.create({ userId: schedule.userId, scheduleId: schedule._id, contactId: c._id, runDate, status: 'queued', ...log });
      const j = await Job.create({
        scheduleId: schedule._id, contactId: c._id, userId: schedule.userId, runDate,
        subject: `Hi ${c.name}`, body: `<p>Hello ${c.name}</p>`, text: `Hello ${c.name}`, recipientEmail: c.email, ...job,
      });
      out.push({ c, j });
    }
    return out;
  };
  const logOf = (j) => EmailLog.findOne({ scheduleId: j.scheduleId, contactId: j.contactId, runDate: j.runDate }).lean();

  describe('worker', () => {
    test('success: job completed, log sent with attempts and sentAt, correct mail payload', async () => {
      const sent = [];
      mock.method(mailer, 'sendMail', async (m) => { sent.push(m); return {}; });
      const [{ c, j }] = await seed(1);
      expect(await worker.drain({ pause: noPause })).toBe(1);
      expect(sent).toEqual([{ to: c.email, subject: 'Hi N0', html: '<p>Hello N0</p>', text: 'Hello N0' }]);
      const job = await Job.findById(j._id).lean();
      expect(job).toMatchObject({ status: 'completed', attempts: 1 });
      expect(job.lockedAt).toBeUndefined();
      const log = await logOf(j);
      expect(log).toMatchObject({ status: 'sent', attempts: 1 });
      expect(log.sentAt).toBeInstanceOf(Date);
    });

    test('failure: exponential backoff 1m, 5m, then permanently failed after 3 attempts', async () => {
      mock.method(mailer, 'sendMail', async () => { throw new Error('SMTP down'); });
      const [{ j }] = await seed(1);
      const due = () => Job.updateOne({ _id: j._id }, { nextAttemptAt: new Date(Date.now() - 1000) });
      const mins = (job) => (job.nextAttemptAt.getTime() - Date.now()) / 60000;

      await worker.drain({ pause: noPause });
      let job = await Job.findById(j._id).lean();
      expect(job).toMatchObject({ status: 'pending', attempts: 1, lastError: 'SMTP down' });
      expect(mins(job)).toBeGreaterThan(0.9); expect(mins(job)).toBeLessThan(1.1);
      expect(await logOf(j)).toMatchObject({ status: 'queued', attempts: 1, error: 'SMTP down' });
      expect(await worker.drain({ pause: noPause })).toBe(0); // not due yet -> not retried early

      await due();
      await worker.drain({ pause: noPause });
      job = await Job.findById(j._id).lean();
      expect(job).toMatchObject({ status: 'pending', attempts: 2 });
      expect(mins(job)).toBeGreaterThan(4.9); expect(mins(job)).toBeLessThan(5.1);
      expect(await logOf(j)).toMatchObject({ status: 'queued', attempts: 2 });

      await due();
      await worker.drain({ pause: noPause });
      job = await Job.findById(j._id).lean();
      expect(job).toMatchObject({ status: 'failed', attempts: 3, lastError: 'SMTP down' });
      expect(await logOf(j)).toMatchObject({ status: 'failed', attempts: 3, error: 'SMTP down' });

      await due();
      expect(await worker.drain({ pause: noPause })).toBe(0); // failed jobs are never retried
      expect(mailer.sendMail.mock.callCount()).toBe(3);
    });

    test('a retry that succeeds marks the log sent with the total attempts and clears the error', async () => {
      let calls = 0;
      mock.method(mailer, 'sendMail', async () => { if (++calls === 1) throw new Error('blip'); return {}; });
      const [{ j }] = await seed(1);
      await worker.drain({ pause: noPause });
      await Job.updateOne({ _id: j._id }, { nextAttemptAt: new Date(Date.now() - 1000) });
      await worker.drain({ pause: noPause });
      expect(await Job.findById(j._id).lean()).toMatchObject({ status: 'completed', attempts: 2 });
      const log = await logOf(j);
      expect(log).toMatchObject({ status: 'sent', attempts: 2 });
      expect(log.error).toBeUndefined();
    });

    test('processes batches of 50 with a pause between batches (not after the last)', async () => {
      mock.method(mailer, 'sendMail', async () => ({}));
      await seed(120);
      const pauses = [];
      expect(await worker.drain({ pause: async (ms) => { pauses.push(ms); } })).toBe(120);
      expect(pauses).toEqual([1000, 1000]); // batches: 50, 50, 20
      expect(await Job.countDocuments({ status: 'completed' })).toBe(120);
      expect(await EmailLog.countDocuments({ status: 'sent' })).toBe(120);
    });

    test('concurrent ticks never send the same job twice', async () => {
      const to = [];
      mock.method(mailer, 'sendMail', async (m) => { to.push(m.to); return {}; });
      await seed(60);
      const counts = await Promise.all([worker.drain({ pause: noPause }), worker.drain({ pause: noPause }), worker.drain({ pause: noPause })]);
      expect(counts.reduce((a, b) => a + b, 0)).toBe(60);
      expect(to).toHaveLength(60);
      expect(new Set(to).size).toBe(60);
    });

    test('ignores jobs that are not yet due, are paused in processing, or already finished', async () => {
      mock.method(mailer, 'sendMail', async () => ({}));
      await seed(1, { job: { nextAttemptAt: new Date(Date.now() + 3600e3) } });
      await seed(1, { job: { status: 'processing', lockedAt: new Date() } });
      await seed(1, { job: { status: 'completed' } });
      expect(await worker.drain({ pause: noPause })).toBe(0);
      expect(mailer.sendMail.mock.callCount()).toBe(0);
    });

    test('recovers jobs orphaned in processing by a crash, but not fresh ones', async () => {
      mock.method(mailer, 'sendMail', async () => ({}));
      const [{ j: stale }] = await seed(1, { job: { status: 'processing', lockedAt: new Date(Date.now() - 20 * 60e3) } });
      const [{ j: fresh }] = await seed(1, { job: { status: 'processing', lockedAt: new Date(Date.now() - 60e3) } });
      await worker.drain({ pause: noPause });
      expect((await Job.findById(stale._id).lean()).status).toBe('completed');
      expect((await Job.findById(fresh._id).lean()).status).toBe('processing');
    });

    test('does not email a contact who unsubscribed (or was deleted) after the job was queued', async () => {
      mock.method(mailer, 'sendMail', async () => ({}));
      const [{ c, j }] = await seed(1);
      await Contact.updateOne({ _id: c._id }, { unsubscribed: true });
      const [{ c: gone, j: j2 }] = await seed(1);
      await Contact.deleteOne({ _id: gone._id });
      await worker.drain({ pause: noPause });
      expect(mailer.sendMail.mock.callCount()).toBe(0);
      expect(await Job.findById(j._id).lean()).toMatchObject({ status: 'failed', attempts: 0, lastError: 'Skipped: contact unsubscribed' });
      expect(await logOf(j)).toMatchObject({ status: 'failed', error: 'Skipped: contact unsubscribed' });
      expect(await logOf(j2)).toMatchObject({ status: 'failed', error: 'Skipped: contact no longer exists' });
    });

    test('one failing recipient does not affect the rest of the batch', async () => {
      const [{ c: bad }] = await seed(1);
      await seed(4);
      mock.method(mailer, 'sendMail', async (m) => { if (m.to === bad.email) throw new Error('550 no such user'); return {}; });
      await worker.drain({ pause: noPause });
      expect(await Job.countDocuments({ status: 'completed' })).toBe(4);
      expect(await Job.countDocuments({ status: 'pending', attempts: 1 })).toBe(1);
    });
  });

  describe('GET /logs', () => {
    let schedB;
    beforeEach(async () => {
      schedB = await Schedule.create({ userId: userB, templateId: template._id, type: 'daily', time: '09:00', nextRunAt: new Date(Date.now() + 3600e3) });
      await seed(3, { runDate: '2026-12-01T03:30:00.000Z', log: { status: 'sent' } });
      await seed(2, { runDate: '2026-12-02T03:30:00.000Z', log: { status: 'failed', error: 'x' } });
      await seed(1, { runDate: '2026-12-03T03:30:00.000Z' }); // queued
      await seed(4, { schedule: schedB, runDate: '2026-12-02T03:30:00.000Z', log: { status: 'sent' } });
    });
    const get = (q, u = userA, role = 'Editor') => request(app).get(`/logs${q}`).set(tok(u, role));

    test('auth required, validation enforced', async () => {
      expect((await request(app).get('/logs')).status).toBe(401);
      expect((await get('?status=bogus')).status).toBe(400);
      expect((await get('?startDate=nope')).status).toBe(400);
      expect((await get('?scheduleId=123')).status).toBe(400);
      expect((await get('?limit=500')).status).toBe(400);
    });

    test('Editor and Viewer see only own logs; Admin sees all', async () => {
      const a = await get('?limit=100');
      expect(a.body.data.total).toBe(6);
      expect(a.body.data.items.every((l) => String(l.userId) === String(userA))).toBe(true);
      expect((await get('?limit=100', userA, 'Viewer')).body.data.total).toBe(6);
      expect((await get('?limit=100', userB)).body.data.total).toBe(4);
      expect((await get('?limit=100', oid(), 'Admin')).body.data.total).toBe(10);
      expect((await get(`?scheduleId=${schedB._id}`)).body.data.total).toBe(0); // can't peek at someone else's schedule
      expect((await get(`?scheduleId=${schedB._id}`, oid(), 'Admin')).body.data.total).toBe(4);
    });

    test('filters: scheduleId, status, date range (inclusive end day), combined', async () => {
      expect((await get(`?scheduleId=${schedA._id}`)).body.data.total).toBe(6);
      expect((await get('?status=sent')).body.data.total).toBe(3);
      expect((await get('?status=failed')).body.data.total).toBe(2);
      expect((await get('?status=queued')).body.data.total).toBe(1);
      expect((await get('?startDate=2026-12-02')).body.data.total).toBe(3);
      expect((await get('?endDate=2026-12-02')).body.data.total).toBe(5); // whole of Dec 2 included
      expect((await get('?startDate=2026-12-02&endDate=2026-12-02')).body.data.total).toBe(2);
      expect((await get('?endDate=2026-12-02T00:00:00Z')).body.data.total).toBe(3);
      expect((await get('?status=sent&startDate=2026-12-02')).body.data.total).toBe(0);
    });

    test('pagination and contact details', async () => {
      const p1 = await get('?limit=4&page=1');
      const p2 = await get('?limit=4&page=2');
      expect(p1.body.data).toMatchObject({ page: 1, limit: 4, total: 6, totalPages: 2 });
      expect(p1.body.data.items).toHaveLength(4);
      expect(p2.body.data.items).toHaveLength(2);
      const ids = [...p1.body.data.items, ...p2.body.data.items].map((l) => l._id);
      expect(new Set(ids).size).toBe(6);
      expect(p1.body.data.items[0]).toMatchObject({ contactEmail: expect.stringContaining('@x.com'), contactName: expect.any(String) });
    });
  });

  describe('GET /schedules/:id/stats', () => {
    const stats = (id, u = userA, role = 'Editor') => request(app).get(`/schedules/${id}/stats`).set(tok(u, role));

    test('counts the most recent run only; queued counts as pending', async () => {
      await seed(5, { runDate: '2026-12-01T03:30:00.000Z', log: { status: 'sent' } }); // older run, ignored
      await seed(2, { runDate: '2026-12-02T03:30:00.000Z', log: { status: 'sent' } });
      await seed(1, { runDate: '2026-12-02T03:30:00.000Z', log: { status: 'failed' } });
      await seed(3, { runDate: '2026-12-02T03:30:00.000Z' }); // queued
      const r = await stats(schedA._id);
      expect(r.status).toBe(200);
      expect(r.body.data).toEqual({ runDate: '2026-12-02T03:30:00.000Z', sent: 2, failed: 1, pending: 3, total: 6 });
    });

    test('no runs yet -> zeros; ownership enforced; Viewer and Admin allowed; bad id', async () => {
      expect((await stats(schedA._id)).body.data).toEqual({ runDate: null, sent: 0, failed: 0, pending: 0, total: 0 });
      expect((await stats(schedA._id, userA, 'Viewer')).status).toBe(200);
      expect((await stats(schedA._id, userB)).status).toBe(404);
      expect((await stats(schedA._id, oid(), 'Admin')).status).toBe(200);
      expect((await stats('nope')).status).toBe(400);
      expect((await request(app).get(`/schedules/${schedA._id}/stats`)).status).toBe(401);
    });
  });

  test('end to end: send-now -> worker -> logs and stats show sent', async () => {
    mock.method(mailer, 'sendMail', async () => ({}));
    await Contact.create({ userId: userA, email: 'a@x.com', name: 'Ann' });
    await Contact.create({ userId: userA, email: 'b@x.com', name: 'Bob' });
    const r = await request(app).post(`/schedules/${schedA._id}/send-now`).set(tok(userA));
    expect(r.body.data.enqueued).toBe(2);
    expect(await worker.drain({ pause: noPause })).toBe(2);
    const sent = mailer.sendMail.mock.calls.map((c) => c.arguments[0]);
    expect(sent.map((m) => m.to).sort()).toEqual(['a@x.com', 'b@x.com']);
    expect(sent[0].subject).toMatch(/^Hi (Ann|Bob)$/);
    expect(sent[0].html).toContain('/unsubscribe/');
    const stats = await request(app).get(`/schedules/${schedA._id}/stats`).set(tok(userA));
    expect(stats.body.data).toMatchObject({ sent: 2, failed: 0, pending: 0, total: 2 });
    expect((await request(app).get('/logs?status=sent').set(tok(userA))).body.data.total).toBe(2);
  });
});
process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test_access';
process.env.JWT_REFRESH_SECRET = 'test_refresh';
process.env.BASE_URL = 'http://localhost:3000';

// Runs with Node's built-in runner (node --test), not Jest: the MongoDB driver's handshake breaks inside Jest's
// sandboxed realm. Jest's standalone `expect` is reused so assertions read the same.
const { describe, test, before, after, beforeEach, mock } = require('node:test');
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
const { computeNextRun } = require('../../src/utils/scheduleTime');
const { enqueueScheduleRun } = require('../../src/services/schedulerService');
const scheduler = require('../../src/jobs/scheduler');

const oid = () => new mongoose.Types.ObjectId();
const tok = (id, role = 'Editor') => ({
  Authorization: `Bearer ${jwt.sign({ role }, process.env.JWT_ACCESS_SECRET, { subject: String(id), expiresIn: '15m' })}`,
});

describe('computeNextRun (pure)', () => {
  const now = new Date('2026-12-02T10:00:00Z'); // Wed 15:30 IST
  const iso = (d) => d && d.toISOString();

  test('daily: later today vs tomorrow, always strictly in the future', () => {
    expect(iso(computeNextRun({ type: 'daily', time: '16:00' }, now))).toBe('2026-12-02T10:30:00.000Z');
    expect(iso(computeNextRun({ type: 'daily', time: '09:00' }, now))).toBe('2026-12-03T03:30:00.000Z');
    const exact = new Date('2026-12-02T10:30:00Z'); // exactly 16:00 IST -> must roll to tomorrow
    expect(iso(computeNextRun({ type: 'daily', time: '16:00' }, exact))).toBe('2026-12-03T10:30:00.000Z');
  });

  test('weekly: picks the nearest allowed weekday (0=Sunday)', () => {
    expect(iso(computeNextRun({ type: 'weekly', time: '09:00', daysOfWeek: [1] }, now))).toBe('2026-12-07T03:30:00.000Z'); // Mon
    expect(iso(computeNextRun({ type: 'weekly', time: '09:00', daysOfWeek: [0] }, now))).toBe('2026-12-06T03:30:00.000Z'); // Sun
    expect(iso(computeNextRun({ type: 'weekly', time: '09:00', daysOfWeek: [3] }, now))).toBe('2026-12-09T03:30:00.000Z'); // Wed passed -> next Wed
    expect(iso(computeNextRun({ type: 'weekly', time: '16:00', daysOfWeek: [3, 5] }, now))).toBe('2026-12-02T10:30:00.000Z');
  });

  test('DST-aware wall-clock time in other zones', () => {
    const tz = 'America/New_York';
    // 10:00 EST on Mar 7 2026 -> next 09:00 is Mar 8, after the spring-forward (EDT, UTC-4)
    expect(iso(computeNextRun({ type: 'daily', time: '09:00', timezone: tz }, new Date('2026-03-07T15:00:00Z')))).toBe('2026-03-08T13:00:00.000Z');
    expect(iso(computeNextRun({ type: 'daily', time: '09:00', timezone: tz }, new Date('2026-03-06T15:00:00Z')))).toBe('2026-03-07T14:00:00.000Z'); // still EST
  });

  test('one-time', () => {
    expect(iso(computeNextRun({ type: 'one-time', sendAt: '2026-12-25T00:00:00Z' }, now))).toBe('2026-12-25T00:00:00.000Z');
    expect(computeNextRun({ type: 'one-time', sendAt: '2026-01-01T00:00:00Z' }, now)).toBeNull();
  });
});

describe('with MongoDB', () => {
  let userA;
  let userB;
  let template;

  before(db.connect);
  after(db.disconnect);
  beforeEach(async () => {
    await db.clear();
    userA = oid();
    userB = oid();
    template = await Template.create({ userId: userA, name: 'Morning', subject: 'Hi {{name}}', body: '<p>Hello {{name}} ({{group}})</p>', type: 'greeting' });
  });

  const mkContacts = async () => {
    const mk = (o) => Contact.create({ userId: userA, ...o });
    return {
      a: await mk({ email: 'a@x.com', name: 'Ann', group: 'Sales' }),
      b: await mk({ email: 'b@x.com', name: 'Bob', group: 'Sales' }),
      c: await mk({ email: 'c@x.com', name: 'Cy', group: 'Eng' }),
      u: await mk({ email: 'u@x.com', name: 'Unsub', group: 'Sales', unsubscribed: true }),
      other: await Contact.create({ userId: userB, email: 'o@x.com', name: 'Other', group: 'Sales' }),
    };
  };
  const mkSchedule = (o = {}) =>
    Schedule.create({ userId: userA, templateId: template._id, type: 'daily', time: '09:00', recipientFilter: { type: 'all' }, nextRunAt: new Date(Date.now() + 3600e3), ...o });

  describe('/schedules API', () => {
    const body = () => ({ templateId: String(template._id), type: 'daily', time: '09:00' });

    test('auth required and Viewer is read-only', async () => {
      expect((await request(app).get('/schedules')).status).toBe(401);
      const s = await mkSchedule();

      expect((await request(app).get('/schedules').set(tok(userA, 'Viewer'))).status).toBe(200);
      expect((await request(app).post('/schedules').set(tok(userA, 'Viewer')).send(body())).status).toBe(403);
      expect((await request(app).patch(`/schedules/${s._id}`).set(tok(userA, 'Viewer')).send({ isActive: false })).status).toBe(403);
      expect((await request(app).delete(`/schedules/${s._id}`).set(tok(userA, 'Viewer'))).status).toBe(403);
      expect((await request(app).post(`/schedules/${s._id}/send-now`).set(tok(userA, 'Viewer'))).status).toBe(403);
    });

    test('create: defaults, nextRunAt in UTC, and validation', async () => {
      const r = await request(app).post('/schedules').set(tok(userA)).send(body());
      expect(r.status).toBe(201);
      expect(r.body.data).toMatchObject({ timezone: 'Asia/Kolkata', isActive: true, recipientFilter: { type: 'all' } });
      expect(new Date(r.body.data.nextRunAt).getTime()).toBeGreaterThan(Date.now());
      expect(new Date(r.body.data.nextRunAt).toISOString()).toBe(computeNextRun({ type: 'daily', time: '09:00' }).toISOString());

      const bad = async (b) => (await request(app).post('/schedules').set(tok(userA)).send(b)).status;
      expect(await bad({ ...body(), type: 'weekly' })).toBe(400); // no daysOfWeek
      expect(await bad({ ...body(), time: '25:00' })).toBe(400);
      expect(await bad({ ...body(), time: undefined })).toBe(400);
      expect(await bad({ ...body(), timezone: 'Mars/Base' })).toBe(400);
      expect(await bad({ ...body(), daysOfWeek: [1] })).toBe(400); // not allowed on daily
      expect(await bad({ ...body(), templateId: 'nope' })).toBe(400);
      expect(await bad({ ...body(), recipientFilter: { type: 'group' } })).toBe(400);
      expect(await bad({ ...body(), recipientFilter: { type: 'ids', contactIds: [] } })).toBe(400);
      expect(await bad({ type: 'one-time', templateId: String(template._id), sendAt: '2020-01-01T00:00:00Z' })).toBe(400); // past
      expect(await bad({ ...body(), templateId: String(oid()) })).toBe(404);
      expect(await bad({ ...body(), recipientFilter: { type: 'ids', contactIds: [String(oid())] } })).toBe(400);
      const ok = await bad({ type: 'one-time', templateId: String(template._id), sendAt: new Date(Date.now() + 86400e3).toISOString(), timezone: 'UTC' });
      expect(ok).toBe(201);
    });

    test("cannot use another user's template", async () => {
      expect((await request(app).post('/schedules').set(tok(userB)).send(body())).status).toBe(404);
    });

    test('list shows template name and is scoped', async () => {
      await mkSchedule();
      await Schedule.create({ userId: userB, templateId: template._id, type: 'daily', time: '09:00' });
      const r = await request(app).get('/schedules').set(tok(userA));
      expect(r.body.data).toHaveLength(1);
      expect(r.body.data[0]).toMatchObject({ templateName: 'Morning', isActive: true });
      expect(r.body.data[0]).toHaveProperty('nextRunAt');
    });

    test('patch: edit time recalculates, pause/resume, ownership, revalidation', async () => {
      const s = await mkSchedule();
      const patch = (id, b, u = userA) => request(app).patch(`/schedules/${id}`).set(tok(u)).send(b);

      let r = await patch(s._id, { time: '23:30', timezone: 'UTC' });
      expect(r.status).toBe(200);
      expect(new Date(r.body.data.nextRunAt).toISOString()).toBe(computeNextRun({ type: 'daily', time: '23:30', timezone: 'UTC' }).toISOString());

      r = await patch(s._id, { isActive: false });
      expect(r.body.data.isActive).toBe(false);
      const pausedNext = r.body.data.nextRunAt;
      await Schedule.updateOne({ _id: s._id }, { nextRunAt: new Date('2020-01-01') }); // stale while paused
      r = await patch(s._id, { isActive: true });
      expect(r.body.data.isActive).toBe(true);
      expect(new Date(r.body.data.nextRunAt).getTime()).toBeGreaterThan(Date.now());
      expect(pausedNext).toBeTruthy();

      expect((await patch(s._id, { daysOfWeek: [1] })).status).toBe(400); // daily can't have days
      expect((await patch(s._id, {})).status).toBe(400);
      expect((await patch(s._id, { time: '09:00' }, userB)).status).toBe(404);
      expect((await patch(s._id, { recipientFilter: { type: 'group', group: 'Sales' } })).body.data.recipientFilter).toMatchObject({ type: 'group', group: 'Sales' });
      expect((await patch(s._id, { templateId: String(oid()) })).status).toBe(404);
    });

    test('resuming a finished one-time schedule with a past sendAt is rejected', async () => {
      const s = await mkSchedule({ type: 'one-time', time: undefined, sendAt: new Date('2020-01-01'), isActive: false, nextRunAt: null });
      const r = await request(app).patch(`/schedules/${s._id}`).set(tok(userA)).send({ isActive: true });
      expect(r.status).toBe(400);
    });

    test('delete: owner only', async () => {
      const s = await mkSchedule();
      expect((await request(app).delete(`/schedules/${s._id}`).set(tok(userB))).status).toBe(404);
      expect((await request(app).delete(`/schedules/${s._id}`).set(tok(userA))).status).toBe(200);
      expect(await Schedule.countDocuments()).toBe(0);
    });

    test('send-now enqueues without touching nextRunAt/lastRunAt', async () => {
      await mkContacts();
      const s = await mkSchedule();
      const r = await request(app).post(`/schedules/${s._id}/send-now`).set(tok(userA));
      expect(r.status).toBe(200);
      expect(r.body.data).toMatchObject({ total: 3, enqueued: 3, skipped: 0 });
      const after = await Schedule.findById(s._id).lean();
      expect(after.nextRunAt.getTime()).toBe(s.nextRunAt.getTime());
      expect(after.lastRunAt).toBeFalsy();
      expect(await Job.countDocuments()).toBe(3);
      expect((await request(app).post(`/schedules/${s._id}/send-now`).set(tok(userB))).status).toBe(404);
    });
  });

  describe('enqueueScheduleRun', () => {
    test('renders per contact, excludes unsubscribed and other users, creates log + job', async () => {
      const c = await mkContacts();
      const s = await mkSchedule();
      const res = await enqueueScheduleRun(s.toObject(), '2026-12-02T03:30:00.000Z');
      expect(res).toMatchObject({ total: 3, enqueued: 3, skipped: 0 });

      const jobs = await Job.find().lean();
      expect(jobs.map((j) => j.recipientEmail).sort()).toEqual(['a@x.com', 'b@x.com', 'c@x.com']);
      const ann = jobs.find((j) => j.recipientEmail === 'a@x.com');
      expect(ann).toMatchObject({ status: 'pending', attempts: 0, subject: 'Hi Ann', runDate: '2026-12-02T03:30:00.000Z' });
      expect(ann.body).toContain('Hello Ann (Sales)');
      expect(ann.body).toContain('/unsubscribe/');
      expect(ann.text).toContain('/unsubscribe/');
      expect(String(ann.userId)).toBe(String(userA));
      expect(ann.nextAttemptAt).toBeInstanceOf(Date);
      expect((await EmailLog.find().lean()).every((l) => l.status === 'queued' && l.attempts === 0)).toBe(true);
      expect(await EmailLog.countDocuments()).toBe(3);
      expect(jobs.find((j) => String(j.contactId) === String(c.u._id))).toBeUndefined();
    });

    test('is idempotent per runDate, but a new runDate enqueues again', async () => {
      await mkContacts();
      const s = (await mkSchedule()).toObject();
      await enqueueScheduleRun(s, 'run-1');
      const again = await enqueueScheduleRun(s, 'run-1');
      expect(again).toMatchObject({ total: 3, enqueued: 0, skipped: 3 });
      expect(await Job.countDocuments()).toBe(3);
      expect((await enqueueScheduleRun(s, 'run-2')).enqueued).toBe(3);
      expect(await Job.countDocuments()).toBe(6);
      // concurrent duplicates still produce exactly one per contact
      await Promise.all([enqueueScheduleRun(s, 'run-3'), enqueueScheduleRun(s, 'run-3')]);
      expect(await Job.countDocuments({ runDate: 'run-3' })).toBe(3);
      expect(await EmailLog.countDocuments({ runDate: 'run-3' })).toBe(3);
    });

    test('recipient filters: group and ids', async () => {
      const c = await mkContacts();
      let s = (await mkSchedule({ recipientFilter: { type: 'group', group: 'Sales' } })).toObject();
      expect((await enqueueScheduleRun(s, 'g')).enqueued).toBe(2); // Ann, Bob (not unsubscribed, not other user's)
      s = (await mkSchedule({ recipientFilter: { type: 'ids', contactIds: [c.a._id, c.u._id, c.other._id] } })).toObject();
      const res = await enqueueScheduleRun(s, 'i');
      expect(res.enqueued).toBe(1); // only Ann: unsubscribed and foreign contacts are excluded
    });

    test('heals a crash between EmailLog and Job creation', async () => {
      await mkContacts();
      const s = (await mkSchedule()).toObject();
      await enqueueScheduleRun(s, 'h');
      await Job.deleteOne({ recipientEmail: 'a@x.com' }); // simulate lost job, log still 'queued'
      await EmailLog.updateOne({ status: 'queued' }, {}); // no-op, keep all queued
      const res = await enqueueScheduleRun(s, 'h');
      expect(res.enqueued).toBe(1);
      expect(await Job.countDocuments({ runDate: 'h' })).toBe(3);
    });

    test('does not re-enqueue contacts whose log is already sent', async () => {
      await mkContacts();
      const s = (await mkSchedule()).toObject();
      await enqueueScheduleRun(s, 'x');
      await EmailLog.updateMany({}, { status: 'sent' });
      await Job.deleteMany({}); // e.g. completed jobs cleaned up
      expect((await enqueueScheduleRun(s, 'x')).enqueued).toBe(0);
    });

    test('missing template throws TEMPLATE_MISSING', async () => {
      const s = (await mkSchedule({ templateId: oid() })).toObject();
      await expect(enqueueScheduleRun(s, 'z')).rejects.toMatchObject({ code: 'TEMPLATE_MISSING' });
    });
  });

  describe('scheduler tick', () => {
    const past = (ms) => new Date(Date.now() - ms);

    test('daily: advances nextRunAt strictly into the future, sets lastRunAt, runDate = scheduled instant', async () => {
      await mkContacts();
      const due = past(5 * 60e3);
      const s = await mkSchedule({ nextRunAt: due });
      expect(await scheduler.runDueSchedules()).toBe(1);
      const after = await Schedule.findById(s._id).lean();
      expect(after.nextRunAt.getTime()).toBeGreaterThan(Date.now());
      expect(after.isActive).toBe(true);
      expect(after.lastRunAt).toBeInstanceOf(Date);
      const jobs = await Job.find().lean();
      expect(jobs).toHaveLength(3);
      expect(jobs.every((j) => j.runDate === due.toISOString())).toBe(true);
      expect(await scheduler.runDueSchedules()).toBe(0); // nothing due any more
      expect(await Job.countDocuments()).toBe(3);
    });

    test('weekly: next run lands on an allowed weekday', async () => {
      await mkContacts();
      const s = await mkSchedule({ type: 'weekly', daysOfWeek: [1, 4], nextRunAt: past(1000) });
      await scheduler.runDueSchedules();
      const after = await Schedule.findById(s._id).lean();
      expect(after.nextRunAt.getTime()).toBeGreaterThan(Date.now());
      const wd = new Date(after.nextRunAt.getTime() + 5.5 * 3600e3).getUTCDay(); // IST weekday
      expect([1, 4]).toContain(wd);
    });

    test('one-time: fires once then deactivates', async () => {
      await mkContacts();
      const s = await mkSchedule({ type: 'one-time', time: undefined, sendAt: past(1000), nextRunAt: past(1000) });
      await scheduler.runDueSchedules();
      const after = await Schedule.findById(s._id).lean();
      expect(after.isActive).toBe(false);
      expect(after.lastRunAt).toBeInstanceOf(Date);
      expect(await Job.countDocuments()).toBe(3);
      await scheduler.runDueSchedules();
      expect(await Job.countDocuments()).toBe(3);
    });

    test('ignores paused and not-yet-due schedules', async () => {
      await mkContacts();
      await mkSchedule({ isActive: false, nextRunAt: past(1000) });
      await mkSchedule({ nextRunAt: new Date(Date.now() + 3600e3) });
      expect(await scheduler.runDueSchedules()).toBe(0);
      expect(await Job.countDocuments()).toBe(0);
    });

    test('concurrent ticks claim a schedule exactly once', async () => {
      await mkContacts();
      await mkSchedule({ nextRunAt: past(1000) });
      const [x, y] = await Promise.all([scheduler.runDueSchedules(), scheduler.runDueSchedules()]);
      expect(x + y).toBe(1);
      expect(await Job.countDocuments()).toBe(3);
    });

    test('a missed run (server was down for days) fires once, not once per missed day', async () => {
      await mkContacts();
      await mkSchedule({ nextRunAt: past(3 * 86400e3) });
      await scheduler.runDueSchedules();
      expect(await Job.countDocuments()).toBe(3);
    });

    test('missing template deactivates the schedule', async () => {
      const s = await mkSchedule({ templateId: oid(), nextRunAt: past(1000) });
      await scheduler.runDueSchedules();
      expect((await Schedule.findById(s._id).lean()).isActive).toBe(false);
    });

    test('enqueue failure rolls the claim back so the next tick retries', async () => {
      await mkContacts();
      const due = past(1000);
      const s = await mkSchedule({ nextRunAt: due });
      const spy = mock.method(Job, 'bulkWrite', async () => { throw new Error('db blip'); }, { times: 1 });
      await scheduler.runDueSchedules();
      spy.mock.restore();
      const mid = await Schedule.findById(s._id).lean();
      expect(mid.nextRunAt.getTime()).toBe(due.getTime());
      await scheduler.runDueSchedules();
      expect(await Job.countDocuments()).toBe(3); // healed, no duplicates
      expect(await EmailLog.countDocuments()).toBe(3);
    });
  });
});
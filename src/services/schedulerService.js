const Contact = require('../models/Contact');
const Template = require('../models/Template');
const EmailLog = require('../models/EmailLog');
const Job = require('../models/Job');
const AppError = require('../utils/AppError');
const { renderTemplate } = require('../utils/templateRenderer');

const BATCH_SIZE = 500;

const buildContactFilter = (schedule) => {
  const filter = { userId: schedule.userId, unsubscribed: { $ne: true } }; // never email unsubscribed contacts
  const rf = schedule.recipientFilter || { type: 'all' };
  if (rf.type === 'group') filter.group = rf.group;
  else if (rf.type === 'ids') filter._id = { $in: rf.contactIds || [] };
  return filter;
};

// Returns the set of operation indexes that actually inserted a new document (existing ones are left untouched).
const upsertOnce = async (Model, ops) => {
  const result = await Model.bulkWrite(ops, { ordered: false });
  return new Set(Object.keys(result.upsertedIds || {}).map(Number));
};

const processBatch = async (schedule, template, runDate, when, contacts) => {
  const base = { scheduleId: schedule._id, runDate };

  // 1. Idempotency gate: one EmailLog per (schedule, contact, runDate), enforced by the unique index.
  const logOps = contacts.map((c) => ({
    updateOne: {
      filter: { ...base, contactId: c._id },
      update: { $setOnInsert: { userId: schedule.userId, status: 'queued', attempts: 0 } },
      upsert: true,
    },
  }));
  const insertedLogs = await upsertOnce(EmailLog, logOps);

  // 2. Contacts that need a Job: newly logged ones, plus ones whose log is still 'queued' but whose Job is
  //    missing (crash between steps 1 and 2 on a previous attempt). Job creation is itself idempotent.
  const needJob = contacts.filter((_, i) => insertedLogs.has(i));
  const existing = contacts.filter((_, i) => !insertedLogs.has(i));
  if (existing.length) {
    const queued = await EmailLog.find({
      ...base,
      contactId: { $in: existing.map((c) => c._id) },
      status: 'queued',
    })
      .select('contactId')
      .lean();
    const queuedIds = new Set(queued.map((l) => String(l.contactId)));
    needJob.push(...existing.filter((c) => queuedIds.has(String(c._id))));
  }
  if (!needJob.length) return 0;

  const jobOps = needJob.map((c) => {
    const { subject, html, text } = renderTemplate(template, c, {
      userId: schedule.userId,
      date: when,
      timezone: schedule.timezone,
    });
    return {
      updateOne: {
        filter: { ...base, contactId: c._id },
        update: {
          $setOnInsert: {
            userId: schedule.userId,
            subject,
            body: html,
            text,
            recipientEmail: c.email,
            status: 'pending',
            attempts: 0,
            nextAttemptAt: new Date(),
          },
        },
        upsert: true,
      },
    };
  });
  return (await upsertOnce(Job, jobOps)).size;
};

/**
 * Enqueues one Job (+ EmailLog) per eligible contact for a schedule run. Safe to call repeatedly with the
 * same runDate: contacts already logged for that run are skipped.
 * @param {object} schedule  lean schedule document
 * @param {string|Date} runDate  identifies the run (ISO timestamp)
 * @returns {{runDate: string, total: number, enqueued: number, skipped: number}}
 */
const enqueueScheduleRun = async (schedule, runDate) => {
  const runDateStr = runDate instanceof Date ? runDate.toISOString() : String(runDate);
  const parsed = new Date(runDateStr);
  const when = Number.isNaN(parsed.getTime()) ? new Date() : parsed;

  const template = await Template.findOne({ _id: schedule.templateId, userId: schedule.userId }).lean();
  if (!template) {
    const err = new AppError('Template for this schedule no longer exists', 404);
    err.code = 'TEMPLATE_MISSING';
    throw err;
  }

  let total = 0;
  let enqueued = 0;
  let batch = [];
  const flush = async () => {
    if (!batch.length) return;
    enqueued += await processBatch(schedule, template, runDateStr, when, batch);
    total += batch.length;
    batch = [];
  };
  for await (const contact of Contact.find(buildContactFilter(schedule)).lean().cursor()) {
    batch.push(contact);
    if (batch.length >= BATCH_SIZE) await flush();
  }
  await flush();

  return { runDate: runDateStr, total, enqueued, skipped: total - enqueued };
};

module.exports = { enqueueScheduleRun, buildContactFilter };
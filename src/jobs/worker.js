const Job = require('../models/Job');
const EmailLog = require('../models/EmailLog');
const Contact = require('../models/Contact');
const mailer = require('../config/mailer');
const logger = require('../config/logger');

const POLL_MS = 5000;
const BATCH_SIZE = 50;
const BATCH_PAUSE_MS = 1000;
const MAX_ATTEMPTS = 3;
// Delay after the Nth failed attempt. With MAX_ATTEMPTS = 3 only the first two delays are ever used
// (the 3rd failure is final); the 15m entry applies if MAX_ATTEMPTS is raised.
const BACKOFF_MINUTES = [1, 5, 15];
const STALE_LOCK_MS = 10 * 60 * 1000; // a job 'processing' longer than this is assumed orphaned by a crash

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const backoffMs = (failedAttempts) => BACKOFF_MINUTES[Math.min(failedAttempts, BACKOFF_MINUTES.length) - 1] * 60 * 1000;
const logKey = (job) => ({ scheduleId: job.scheduleId, contactId: job.contactId, runDate: job.runDate });

// Atomically claims up to `limit` due jobs. Each findOneAndUpdate flips one document pending -> processing,
// so concurrent workers/ticks can never receive the same job.
const claimJobs = async (limit = BATCH_SIZE) => {
  const claimed = [];
  while (claimed.length < limit) {
    const now = new Date();
    const job = await Job.findOneAndUpdate(
      { status: 'pending', nextAttemptAt: { $lte: now } },
      { $set: { status: 'processing', lockedAt: now } },
      { sort: { nextAttemptAt: 1 }, returnDocument: 'after' }
    ).lean();
    if (!job) break;
    claimed.push(job);
  }
  return claimed;
};

// Returns jobs orphaned in 'processing' (process crashed mid-send) to the queue.
const recoverStaleJobs = async () => {
  const r = await Job.updateMany(
    { status: 'processing', lockedAt: { $lt: new Date(Date.now() - STALE_LOCK_MS) } },
    { $set: { status: 'pending' }, $unset: { lockedAt: 1 } }
  );
  if (r.modifiedCount) logger.warn(`Recovered ${r.modifiedCount} stale job(s)`);
  return r.modifiedCount;
};

const markSent = async (job, attempt) => {
  // Job first: if we crash between the two writes the log is merely stale, rather than risking a re-send.
  await Job.updateOne({ _id: job._id }, { $set: { status: 'completed', attempts: attempt }, $unset: { lockedAt: 1, lastError: 1 } });
  await EmailLog.updateOne(logKey(job), { $set: { status: 'sent', attempts: attempt, sentAt: new Date() }, $unset: { error: 1 } });
};

const markFailed = async (job, attempt, err) => {
  const message = String(err?.message || err).slice(0, 500);
  const exhausted = attempt >= MAX_ATTEMPTS;
  const jobSet = { status: exhausted ? 'failed' : 'pending', attempts: attempt, lastError: message };
  if (!exhausted) jobSet.nextAttemptAt = new Date(Date.now() + backoffMs(attempt));
  await Job.updateOne({ _id: job._id }, { $set: jobSet, $unset: { lockedAt: 1 } });
  await EmailLog.updateOne(logKey(job), { $set: { status: exhausted ? 'failed' : 'queued', attempts: attempt, error: message } });
  logger.warn(`Email to ${job.recipientEmail} failed (attempt ${attempt}/${MAX_ATTEMPTS}): ${message}`);
};

// Not a send attempt: the recipient opted out (or was deleted) after the job was queued.
const markSkipped = async (job, reason) => {
  await Job.updateOne({ _id: job._id }, { $set: { status: 'failed', lastError: reason }, $unset: { lockedAt: 1 } });
  await EmailLog.updateOne(logKey(job), { $set: { status: 'failed', error: reason } });
};

const processJob = async (job, contact) => {
  if (!contact) return markSkipped(job, 'Skipped: contact no longer exists');
  if (contact.unsubscribed) return markSkipped(job, 'Skipped: contact unsubscribed');
  const attempt = (job.attempts || 0) + 1;
  try {
    await mailer.sendMail({ to: job.recipientEmail, subject: job.subject, html: job.body, text: job.text });
  } catch (err) {
    return markFailed(job, attempt, err);
  }
  return markSent(job, attempt);
};

// Claims and sends one batch. Returns the number of jobs claimed.
const runBatch = async () => {
  const jobs = await claimJobs(BATCH_SIZE);
  if (!jobs.length) return 0;
  const contacts = await Contact.find({ _id: { $in: jobs.map((j) => j.contactId) } }).select('unsubscribed').lean();
  const byId = new Map(contacts.map((c) => [String(c._id), c]));
  const results = await Promise.allSettled(jobs.map((j) => processJob(j, byId.get(String(j.contactId)))));
  results.forEach((r, i) => {
    // Only bookkeeping (DB) errors land here; the job stays 'processing' and is recovered if it never resolves.
    if (r.status === 'rejected') logger.error(`Job ${jobs[i]._id} bookkeeping failed: ${r.reason?.message}`);
  });
  return jobs.length;
};

// Drains everything currently due, BATCH_SIZE at a time, pausing between batches to respect SMTP limits.
const drain = async ({ pauseMs = BATCH_PAUSE_MS, pause = sleep } = {}) => {
  await recoverStaleJobs();
  let total = 0;
  for (;;) {
    const n = await runBatch();
    total += n;
    if (n < BATCH_SIZE) break;
    await pause(pauseMs);
  }
  return total;
};

let timer = null;
let running = null;

const start = () => {
  if (timer) return;
  timer = setInterval(() => {
    if (running) return; // previous tick still busy
    running = drain()
      .catch((err) => logger.error(`Worker tick failed: ${err.message}`, { stack: err.stack }))
      .finally(() => {
        running = null;
      });
  }, POLL_MS);
  logger.info(`Email worker started (polling every ${POLL_MS / 1000}s)`);
};

// Stops polling and waits for the in-flight tick, if any.
const stop = async () => {
  if (timer) clearInterval(timer);
  timer = null;
  if (running) await running;
};

module.exports = { start, stop, drain, runBatch, claimJobs, recoverStaleJobs, BATCH_SIZE, MAX_ATTEMPTS, BACKOFF_MINUTES };
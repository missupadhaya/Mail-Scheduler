const cron = require('node-cron');
const Schedule = require('../models/Schedule');
const logger = require('../config/logger');
const { computeNextRun } = require('../utils/scheduleTime');
const { enqueueScheduleRun } = require('../services/schedulerService');

const PAGE = 200;
const MAX_PAGES = 10;

// Claims one due schedule atomically (compare-and-set on nextRunAt) and enqueues its run.
// Safe with several app instances: only the one whose update matches gets the run.
const processSchedule = async (s, now) => {
  const scheduledFor = s.nextRunAt;
  let update;
  if (s.type === 'one-time') {
    update = { isActive: false, nextRunAt: null, lastRunAt: now };
  } else {
    const next = computeNextRun(s, now); // strictly after now, so a missed run fires once, not repeatedly
    update = next ? { nextRunAt: next, lastRunAt: now } : { isActive: false, nextRunAt: null, lastRunAt: now };
  }

  const claimed = await Schedule.findOneAndUpdate(
    { _id: s._id, isActive: true, nextRunAt: scheduledFor },
    { $set: update },
    { returnDocument: 'before' }
  ).lean();
  if (!claimed) return null; // someone else got it

  // runDate is the *scheduled* instant, so a retry or duplicate trigger produces the same key.
  const runDate = scheduledFor.toISOString();
  try {
    const result = await enqueueScheduleRun(claimed, runDate);
    logger.info(`Schedule ${s._id} run ${runDate}: enqueued ${result.enqueued}, skipped ${result.skipped}`);
    return result;
  } catch (err) {
    if (err.code === 'TEMPLATE_MISSING') {
      await Schedule.updateOne({ _id: s._id }, { $set: { isActive: false } });
      logger.error(`Schedule ${s._id} deactivated: template no longer exists`);
      return null;
    }
    // Roll back the claim so the next tick retries; enqueue is idempotent so a partial run is safe to repeat.
    await Schedule.updateOne(
      { _id: s._id },
      { $set: { isActive: claimed.isActive, nextRunAt: scheduledFor, lastRunAt: claimed.lastRunAt ?? null } }
    );
    logger.error(`Schedule ${s._id} enqueue failed, will retry: ${err.message}`, { stack: err.stack });
    return null;
  }
};

const runDueSchedules = async (now = new Date()) => {
  let processed = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const due = await Schedule.find({ isActive: true, nextRunAt: { $lte: now } })
      .sort({ nextRunAt: 1 })
      .limit(PAGE)
      .lean();
    for (const s of due) {
      if (await processSchedule(s, now)) processed++;
    }
    if (due.length < PAGE) break;
  }
  return processed;
};

let task = null;
let running = false;

const start = () => {
  if (task) return task;
  task = cron.schedule('* * * * *', async () => {
    if (running) return; // don't overlap ticks
    running = true;
    try {
      await runDueSchedules();
    } catch (err) {
      logger.error(`Scheduler tick failed: ${err.message}`, { stack: err.stack });
    } finally {
      running = false;
    }
  });
  logger.info('Scheduler started (every minute)');
  return task;
};

const stop = () => {
  if (task) task.stop();
  task = null;
};

module.exports = { start, stop, runDueSchedules, processSchedule };
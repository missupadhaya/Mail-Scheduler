const { DateTime, IANAZone } = require('luxon');

const DEFAULT_TIMEZONE = 'Asia/Kolkata';
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const isValidTimezone = (tz) => typeof tz === 'string' && tz.length > 0 && IANAZone.isValidZone(tz);

/**
 * Computes the next run instant (as a UTC Date) for a schedule, strictly after `now`.
 * - daily:    every day at `time` (wall-clock in `timezone`, DST-aware)
 * - weekly:   on `daysOfWeek` (0=Sunday .. 6=Saturday) at `time`
 * - one-time: `sendAt` if it is still in the future
 * Returns null when there is no future run (past one-time, or weekly with no days).
 */
const computeNextRun = ({ type, time, daysOfWeek, sendAt, timezone } = {}, now = new Date()) => {
  if (type === 'one-time') {
    const d = new Date(sendAt);
    return !Number.isNaN(d.getTime()) && d > now ? d : null;
  }
  if (type !== 'daily' && type !== 'weekly') return null;

  const m = TIME_RE.exec(time || '');
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const zone = isValidTimezone(timezone) ? timezone : DEFAULT_TIMEZONE;
  const allowed = type === 'weekly' ? new Set(daysOfWeek || []) : null;

  const nowInZone = DateTime.fromJSDate(now, { zone });
  for (let i = 0; i <= 8; i++) {
    const candidate = nowInZone.plus({ days: i }).set({ hour, minute, second: 0, millisecond: 0 });
    if (allowed && !allowed.has(candidate.weekday % 7)) continue; // luxon: Mon=1..Sun=7 -> 0=Sun
    const jsDate = candidate.toJSDate();
    if (jsDate > now) return jsDate;
  }
  return null;
};

module.exports = { computeNextRun, isValidTimezone, DEFAULT_TIMEZONE, TIME_RE };
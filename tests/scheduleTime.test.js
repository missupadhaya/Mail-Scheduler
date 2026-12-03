const { computeNextRun, isValidTimezone } = require('../src/utils/scheduleTime');

const next = (schedule, now) => {
  const d = computeNextRun(schedule, new Date(now));
  return d && d.toISOString();
};
const WED = '2026-12-02T10:00:00Z'; // Wednesday, 15:30 in Asia/Kolkata

describe('daily schedules (UTC result across time zones)', () => {
  test('defaults to Asia/Kolkata (UTC+5:30)', () => {
    expect(next({ type: 'daily', time: '09:00' }, WED)).toBe('2026-12-03T03:30:00.000Z'); // 9am already passed today
    expect(next({ type: 'daily', time: '16:00' }, WED)).toBe('2026-12-02T10:30:00.000Z'); // still ahead today
  });

  test.each([
    ['UTC', '12:00', '2026-12-02T12:00:00.000Z'],
    ['Asia/Kathmandu', '09:00', '2026-12-03T03:15:00.000Z'], // UTC+5:45
    ['America/New_York', '09:00', '2026-12-02T14:00:00.000Z'], // EST, UTC-5
    ['Australia/Sydney', '09:00', '2026-12-02T22:00:00.000Z'], // AEDT, UTC+11, next local day
    ['Pacific/Auckland', '09:00', '2026-12-02T20:00:00.000Z'], // NZDT, UTC+13
  ])('%s at %s', (timezone, time, expected) => {
    expect(next({ type: 'daily', time, timezone }, WED)).toBe(expected);
  });

  test('is strictly in the future: a run due exactly now rolls to the next day', () => {
    expect(next({ type: 'daily', time: '16:00' }, '2026-12-02T10:30:00Z')).toBe('2026-12-03T10:30:00.000Z');
    expect(next({ type: 'daily', time: '16:00' }, '2026-12-02T10:29:59Z')).toBe('2026-12-02T10:30:00.000Z');
  });

  test('rolls over month and year boundaries', () => {
    expect(next({ type: 'daily', time: '09:00' }, '2026-12-31T20:00:00Z')).toBe('2027-01-01T03:30:00.000Z');
    expect(next({ type: 'daily', time: '09:00' }, '2028-02-28T20:00:00Z')).toBe('2028-02-29T03:30:00.000Z'); // leap day
  });

  test('keeps the local wall-clock time across DST changes', () => {
    const ny = { type: 'daily', time: '09:00', timezone: 'America/New_York' };
    expect(next(ny, '2026-03-06T15:00:00Z')).toBe('2026-03-07T14:00:00.000Z'); // EST (UTC-5)
    expect(next(ny, '2026-03-07T15:00:00Z')).toBe('2026-03-08T13:00:00.000Z'); // clocks sprang forward -> EDT (UTC-4)
    expect(next(ny, '2026-10-31T20:00:00Z')).toBe('2026-11-01T14:00:00.000Z'); // clocks fell back -> EST again
  });

  test('a local time that does not exist (spring-forward gap) moves to the next valid instant', () => {
    const r = computeNextRun({ type: 'daily', time: '02:30', timezone: 'America/New_York' }, new Date('2026-03-07T12:00:00Z'));
    expect(r.toISOString()).toBe('2026-03-08T07:30:00.000Z'); // 02:30 never happens on Mar 8 -> 03:30 EDT
    expect(r > new Date('2026-03-07T12:00:00Z')).toBe(true);
  });
});

describe('weekly schedules (0 = Sunday)', () => {
  test('picks the nearest allowed weekday', () => {
    expect(next({ type: 'weekly', time: '09:00', daysOfWeek: [1, 3, 5] }, WED)).toBe('2026-12-04T03:30:00.000Z'); // Fri
    expect(next({ type: 'weekly', time: '16:00', daysOfWeek: [1, 3, 5] }, WED)).toBe('2026-12-02T10:30:00.000Z'); // today
    expect(next({ type: 'weekly', time: '09:00', daysOfWeek: [3] }, WED)).toBe('2026-12-09T03:30:00.000Z'); // next week
    expect(next({ type: 'weekly', time: '09:00', daysOfWeek: [0] }, WED)).toBe('2026-12-06T03:30:00.000Z'); // Sunday
  });

  test('the weekday is evaluated in the schedule time zone, not UTC', () => {
    const now = '2026-12-05T20:00:00Z'; // Saturday in UTC, already Sunday 01:30 in Kolkata
    expect(next({ type: 'weekly', time: '09:00', daysOfWeek: [0], timezone: 'Asia/Kolkata' }, now)).toBe('2026-12-06T03:30:00.000Z');
    expect(next({ type: 'weekly', time: '09:00', daysOfWeek: [0], timezone: 'UTC' }, now)).toBe('2026-12-06T09:00:00.000Z');
    expect(next({ type: 'weekly', time: '09:00', daysOfWeek: [6], timezone: 'UTC' }, now)).toBe('2026-12-12T09:00:00.000Z'); // Sat 09:00 UTC passed
  });

  test('no allowed days means no next run', () => {
    expect(computeNextRun({ type: 'weekly', time: '09:00', daysOfWeek: [] }, new Date(WED))).toBeNull();
  });
});

describe('one-time schedules', () => {
  test('returns sendAt normalised to UTC (offsets are honoured)', () => {
    expect(next({ type: 'one-time', sendAt: '2026-12-25T09:00:00+05:30' }, WED)).toBe('2026-12-25T03:30:00.000Z');
    expect(next({ type: 'one-time', sendAt: new Date('2026-12-25T00:00:00Z') }, WED)).toBe('2026-12-25T00:00:00.000Z');
  });

  test('past or present sendAt has no next run', () => {
    expect(computeNextRun({ type: 'one-time', sendAt: '2026-01-01T00:00:00Z' }, new Date(WED))).toBeNull();
    expect(computeNextRun({ type: 'one-time', sendAt: WED }, new Date(WED))).toBeNull(); // not strictly future
    expect(computeNextRun({ type: 'one-time', sendAt: 'garbage' }, new Date(WED))).toBeNull();
  });
});

describe('invariants and validation', () => {
  test('recurring results are always strictly in the future and within 8 days', () => {
    const zones = ['Asia/Kolkata', 'UTC', 'America/New_York', 'Australia/Lord_Howe', 'Pacific/Kiritimati'];
    for (const timezone of zones) {
      for (let i = 0; i < 24 * 8; i++) {
        const now = new Date(Date.parse('2026-03-05T00:07:00Z') + i * 3600e3 * 1.37); // sweeps across DST changes
        for (const s of [{ type: 'daily', time: '00:00' }, { type: 'daily', time: '23:59' }, { type: 'weekly', time: '12:30', daysOfWeek: [2, 6] }]) {
          const r = computeNextRun({ ...s, timezone }, now);
          expect(r.getTime()).toBeGreaterThan(now.getTime());
          expect(r.getTime() - now.getTime()).toBeLessThanOrEqual(8 * 86400e3);
        }
      }
    }
  });

  test('invalid input yields null, an unknown timezone falls back to Asia/Kolkata', () => {
    expect(computeNextRun({ type: 'daily', time: '25:00' }, new Date(WED))).toBeNull();
    expect(computeNextRun({ type: 'monthly', time: '09:00' }, new Date(WED))).toBeNull();
    expect(next({ type: 'daily', time: '09:00', timezone: 'Mars/Base' }, WED)).toBe('2026-12-03T03:30:00.000Z');
  });

  test('isValidTimezone', () => {
    expect(isValidTimezone('Asia/Kolkata')).toBe(true);
    expect(isValidTimezone('America/New_York')).toBe(true);
    expect(isValidTimezone('Mars/Base')).toBe(false);
    expect(isValidTimezone('')).toBe(false);
    expect(isValidTimezone(undefined)).toBe(false);
  });
});
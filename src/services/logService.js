const mongoose = require('mongoose');
const EmailLog = require('../models/EmailLog');
const Schedule = require('../models/Schedule');
const AppError = require('../utils/AppError');

// scope: {} for admins, { userId } for regular users (see scopeToUser).
const list = async (scope, { scheduleId, status, startDate, endDate, page, limit }) => {
  const filter = { ...scope };
  if (scheduleId) filter.scheduleId = scheduleId;
  if (status) filter.status = status;

  // runDate holds ISO timestamps, which sort lexicographically. A date-only endDate includes that whole day (UTC).
  const range = {};
  if (startDate) range.$gte = new Date(startDate).toISOString();
  if (endDate) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(endDate)) range.$lt = new Date(Date.parse(endDate) + 86400000).toISOString();
    else range.$lte = new Date(endDate).toISOString();
  }
  if (Object.keys(range).length) filter.runDate = range;

  const [docs, total] = await Promise.all([
    EmailLog.find(filter)
      .sort({ _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('contactId', 'email name')
      .lean(),
    EmailLog.countDocuments(filter),
  ]);
  const items = docs.map(({ contactId, ...rest }) => ({
    ...rest,
    contactId: contactId?._id ?? null,
    contactEmail: contactId?.email ?? null, // null if the contact was deleted
    contactName: contactId?.name ?? null,
  }));
  return { items, page, limit, total, totalPages: Math.ceil(total / limit) };
};

// Counts for the most recent run of a schedule. "pending" = still queued (including waiting to retry).
const stats = async (scope, scheduleId) => {
  if (!(await Schedule.exists({ _id: scheduleId, ...scope }))) throw new AppError('Schedule not found', 404);
  const latest = await EmailLog.findOne({ scheduleId }).sort({ runDate: -1 }).select('runDate').lean();
  const result = { runDate: latest?.runDate ?? null, sent: 0, failed: 0, pending: 0, total: 0 };
  if (!latest) return result;

  const rows = await EmailLog.aggregate([
    { $match: { scheduleId: new mongoose.Types.ObjectId(scheduleId), runDate: latest.runDate } },
    { $group: { _id: '$status', n: { $sum: 1 } } },
  ]);
  for (const { _id, n } of rows) {
    if (_id === 'sent') result.sent = n;
    else if (_id === 'failed') result.failed = n;
    else result.pending += n;
    result.total += n;
  }
  return result;
};

module.exports = { list, stats };
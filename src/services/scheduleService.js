const Schedule = require('../models/Schedule');
const Template = require('../models/Template');
const Contact = require('../models/Contact');
const AppError = require('../utils/AppError');
const { computeNextRun } = require('../utils/scheduleTime');
const { enqueueScheduleRun } = require('./schedulerService');
const { schemas } = require('../middlewares/validate');

const CONFIG_KEYS = ['templateId', 'type', 'time', 'daysOfWeek', 'sendAt', 'timezone', 'recipientFilter'];

const assertTemplateOwned = async (userId, templateId) => {
  if (!(await Template.exists({ _id: templateId, userId }))) throw new AppError('Template not found', 404);
};

const assertContactsOwned = async (userId, recipientFilter) => {
  if (recipientFilter?.type !== 'ids') return;
  const ids = recipientFilter.contactIds;
  if ((await Contact.countDocuments({ _id: { $in: ids }, userId })) !== ids.length) {
    throw new AppError('One or more contactIds do not exist', 400);
  }
};

const list = async (userId) => {
  const docs = await Schedule.find({ userId }).sort({ nextRunAt: 1, _id: 1 }).populate('templateId', 'name').lean();
  return docs.map(({ templateId, ...rest }) => ({
    ...rest,
    templateId: templateId?._id ?? null,
    templateName: templateId?.name ?? null, // null if the template was deleted
  }));
};

const create = async (userId, data) => {
  await assertTemplateOwned(userId, data.templateId);
  await assertContactsOwned(userId, data.recipientFilter);
  const nextRunAt = computeNextRun(data);
  if (!nextRunAt) throw new AppError('sendAt must be a time in the future', 400);
  const doc = await Schedule.create({ ...data, userId, isActive: true, nextRunAt });
  return doc.toObject();
};

const plain = (v) => JSON.parse(JSON.stringify(v)); // ObjectIds/Dates -> strings, undefined dropped

// Stored filters carry Mongoose defaults (e.g. contactIds: [] on type 'all'); keep only the relevant keys.
const normalizeFilter = (rf = { type: 'all' }) => {
  if (rf.type === 'group') return { type: 'group', group: rf.group };
  if (rf.type === 'ids') return { type: 'ids', contactIds: plain(rf.contactIds || []) };
  return { type: 'all' };
};

const update = async (userId, id, changes) => {
  const existing = await Schedule.findOne({ _id: id, userId }).lean();
  if (!existing) throw new AppError('Schedule not found', 404);

  // Merge onto the current config and re-validate the whole thing (e.g. weekly still needs daysOfWeek).
  const current = {};
  CONFIG_KEYS.forEach((k) => {
    if (existing[k] !== undefined && existing[k] !== null) current[k] = plain(existing[k]);
  });
  current.recipientFilter = normalizeFilter(existing.recipientFilter);
  const { isActive: wantActive, ...configChanges } = changes;
  const { value: merged, error } = schemas.createSchedule.validate({ ...current, ...configChanges }, { abortEarly: false });
  if (error) throw error;

  if (configChanges.templateId) await assertTemplateOwned(userId, merged.templateId);
  if (configChanges.recipientFilter) await assertContactsOwned(userId, merged.recipientFilter);

  const set = {};
  Object.keys(configChanges).forEach((k) => {
    set[k] = merged[k];
  });
  const isActive = wantActive ?? existing.isActive;
  if (wantActive !== undefined) set.isActive = wantActive;

  if (isActive) {
    const nextRunAt = computeNextRun(merged); // recalculated on resume or any edit, always in the future
    if (!nextRunAt) throw new AppError('sendAt must be a time in the future', 400);
    set.nextRunAt = nextRunAt;
  }

  return Schedule.findOneAndUpdate({ _id: id, userId }, { $set: set }, { returnDocument: 'after', runValidators: true }).lean();
};

const remove = async (userId, id) => {
  const s = await Schedule.findOneAndDelete({ _id: id, userId }).lean();
  if (!s) throw new AppError('Schedule not found', 404);
};

// Enqueues immediately with runDate = now. Does not touch nextRunAt / lastRunAt.
const sendNow = async (userId, id) => {
  const schedule = await Schedule.findOne({ _id: id, userId }).lean();
  if (!schedule) throw new AppError('Schedule not found', 404);
  return enqueueScheduleRun(schedule, new Date().toISOString());
};

module.exports = { list, create, update, remove, sendNow };
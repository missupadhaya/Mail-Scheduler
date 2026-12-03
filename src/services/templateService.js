const mongoose = require('mongoose');
const Template = require('../models/Template');
const Contact = require('../models/Contact');
const User = require('../models/User');
const AppError = require('../utils/AppError');
const defaults = require('../utils/defaultTemplates');
const { renderTemplate } = require('../utils/templateRenderer');

// Seeds the 3 default templates only if the user has none. Returns true if it seeded.
const ensureDefaultTemplates = async (userId) => {
  if ((await Template.countDocuments({ userId })) > 0) return false;
  await Template.insertMany(defaults.map((t) => ({ ...t, userId })));
  return true;
};

// Backfill helper for existing users (see scripts/seedDefaultTemplates.js). Returns number of users seeded.
const seedAllUsers = async () => {
  let seeded = 0;
  for await (const u of User.find().select('_id').lean().cursor()) {
    if (await ensureDefaultTemplates(u._id)) seeded++;
  }
  return seeded;
};

const list = (userId) => Template.find({ userId }).sort({ name: 1 }).lean();

const create = async (userId, data) => (await Template.create({ ...data, userId })).toObject();

const update = async (userId, id, changes) => {
  const t = await Template.findOneAndUpdate({ _id: id, userId }, { $set: changes }, { returnDocument: 'after', runValidators: true }).lean();
  if (!t) throw new AppError('Template not found', 404);
  return t;
};

const remove = async (userId, id) => {
  const t = await Template.findOneAndDelete({ _id: id, userId }).lean();
  if (!t) throw new AppError('Template not found', 404);
};

// Renders with the supplied sample contact, else one of the user's contacts, else a built-in sample.
const preview = async (userId, id, sample = {}) => {
  const template = await Template.findOne({ _id: id, userId }).lean();
  if (!template) throw new AppError('Template not found', 404);

  let contact;
  if (sample.name || sample.email || sample.group) {
    contact = { _id: new mongoose.Types.ObjectId(), ...sample };
  } else {
    contact =
      (await Contact.findOne({ userId }).lean()) ||
      { _id: new mongoose.Types.ObjectId(), name: 'Alex', email: 'alex@example.com', group: 'Sales' };
  }
  const { subject, html, text } = renderTemplate(template, contact, { userId });
  return { subject, body: html, text };
};

module.exports = { ensureDefaultTemplates, seedAllUsers, list, create, update, remove, preview };
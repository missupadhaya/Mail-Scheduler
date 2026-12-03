const mongoose = require('mongoose');

const scheduleSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  templateId: { type: mongoose.Schema.Types.ObjectId, ref: 'Template', required: true },
  type: { type: String, enum: ['daily', 'weekly', 'one-time'], required: true },
  time: {
    type: String, // HH:mm
    match: [/^([01]\d|2[0-3]):[0-5]\d$/, 'time must be in HH:mm format'],
  },
  daysOfWeek: { type: [{ type: Number, min: 0, max: 6 }], default: undefined },
  sendAt: { type: Date },
  timezone: { type: String, default: 'Asia/Kolkata' },
  recipientFilter: {
    type: { type: String, enum: ['all', 'group', 'ids'], default: 'all' },
    group: { type: String },
    contactIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Contact' }],
  },
  isActive: { type: Boolean, default: true },
  nextRunAt: { type: Date },
  lastRunAt: { type: Date },
});

scheduleSchema.index({ isActive: 1, nextRunAt: 1 });

module.exports = mongoose.model('Schedule', scheduleSchema);
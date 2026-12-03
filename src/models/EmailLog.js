const mongoose = require('mongoose');

const emailLogSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // owner of the schedule; makes per-user log queries cheap
  scheduleId: { type: mongoose.Schema.Types.ObjectId, ref: 'Schedule' },
  contactId: { type: mongoose.Schema.Types.ObjectId, ref: 'Contact' },
  runDate: { type: String }, // ISO timestamp or YYYY-MM-DD-HH-mm of the scheduled run
  status: { type: String, enum: ['queued', 'sent', 'failed'] },
  attempts: { type: Number, default: 0 },
  error: { type: String },
  sentAt: { type: Date },
});

emailLogSchema.index({ scheduleId: 1, contactId: 1, runDate: 1 }, { unique: true });
emailLogSchema.index({ scheduleId: 1, runDate: -1 }); // latest run lookup for stats
emailLogSchema.index({ userId: 1, _id: -1 }); // per-user log listing

module.exports = mongoose.model('EmailLog', emailLogSchema);
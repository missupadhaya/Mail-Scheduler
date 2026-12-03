const mongoose = require('mongoose');

const jobSchema = new mongoose.Schema({
  scheduleId: { type: mongoose.Schema.Types.ObjectId, ref: 'Schedule' },
  contactId: { type: mongoose.Schema.Types.ObjectId, ref: 'Contact' },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  runDate: { type: String },
  subject: { type: String },
  body: { type: String },
  text: { type: String }, // plain-text alternative
  recipientEmail: { type: String },
  status: { type: String, enum: ['pending', 'processing', 'completed', 'failed'], default: 'pending' },
  attempts: { type: Number, default: 0 },
  nextAttemptAt: { type: Date, default: Date.now },
  lastError: { type: String },
  lockedAt: { type: Date }, // set while 'processing'; used to recover jobs orphaned by a crash
});

jobSchema.index({ status: 1, nextAttemptAt: 1 });
// One job per (schedule, contact, run): backs up the EmailLog idempotency guarantee.
jobSchema.index({ scheduleId: 1, contactId: 1, runDate: 1 }, { unique: true });

module.exports = mongoose.model('Job', jobSchema);
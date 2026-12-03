const mongoose = require('mongoose');

const contactSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  name: { type: String, default: 'there', trim: true },
  email: { type: String, required: true, lowercase: true, trim: true },
  birthday: {
    type: String, // YYYY-MM-DD
    match: [/^\d{4}-\d{2}-\d{2}$/, 'birthday must be in YYYY-MM-DD format'],
  },
  group: { type: String, trim: true },
  unsubscribed: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
});

contactSchema.index({ userId: 1, email: 1 }, { unique: true });

module.exports = mongoose.model('Contact', contactSchema);
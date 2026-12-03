const mongoose = require('mongoose');

const templateSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  name: { type: String, required: true, trim: true },
  subject: { type: String, required: true },
  body: { type: String, required: true },
  type: { type: String, enum: ['greeting', 'custom'], required: true },
});

module.exports = mongoose.model('Template', templateSchema);
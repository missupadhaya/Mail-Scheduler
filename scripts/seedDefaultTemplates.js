// Backfills the 3 default templates for existing users who have 0 templates.
// Usage: npm run seed:templates
require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../src/config/db');
const { seedAllUsers } = require('../src/services/templateService');

(async () => {
  await connectDB();
  const n = await seedAllUsers();
  console.log(`Seeded default templates for ${n} user(s).`);
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});